const crypto = require('crypto');
const QRCode = require('qrcode');
const { Op, fn, col } = require('sequelize');
const { sequelize, Pesanan, Event, KategoriTiket, User, Tiket, Artis } = require('../models');
const { withPembeli } = require('../utils/pesananFormat');
const { assertEventOpenForSale } = require('../utils/eventSales');
const { terbitkanTiket, daftarTiket } = require('../services/tiketService');
const { tutupTanpaBayar, terapkanStatusGateway } = require('../services/pembayaranService');
const { batalkanPesananLunas, prosesRefundGateway, validasiAlasan } = require('../services/refundService');
const { catat, rupiah } = require('../services/auditService');
const {
  createSnapTransaction,
  getTransactionStatus,
  cancelTransaction,
  isConfigured: midtransSiap,
} = require('../services/midtransService');
const { sendEtiketEmail } = require('../services/emailService');
const { normalizeEvent } = require('./eventController');
const { whereAkses, assertBolehAksesEvent } = require('../utils/penugasan');
const { parseRentang, escapeLike } = require('../utils/rentangWib');
const { shiftTerbukaUser, shiftWajib } = require('../services/shiftService');
const { notifTransaksiOffline } = require('../services/notifikasiService');

const MAX_TIKET = 5; // sama dengan batas di model Pesanan
const METODE_BAYAR = ['tunai', 'midtrans'];
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000; // Asia/Jakarta (UTC+7, tanpa DST)
const DAY_MS = 24 * 60 * 60 * 1000;

// Masa berlaku sesi Midtrans untuk penjualan di loket (pembeli sedang berdiri di depan kasir).
const MIDTRANS_EXPIRY_MENIT = Number(process.env.OFFLINE_MIDTRANS_EXPIRY_MINUTES) || 15;
// Petugas offline hanya boleh membatalkan transaksinya dalam jangka waktu ini; admin tanpa batas.
const BATAL_JENDELA_JAM = Number(process.env.OFFLINE_VOID_WINDOW_HOURS) || 24;
const IDEMPOTENCY_REGEX = /^[A-Za-z0-9_-]{8,64}$/;

const generateKodeTiket = () => 'TKT-' + crypto.randomBytes(4).toString('hex').toUpperCase();

const httpError = (status, message) => {
  const err = new Error(message);
  err.status = status;
  return err;
};

const handleError = (res, error) => {
  if (error.status) {
    return res.status(error.status).json({ success: false, message: error.message });
  }
  if (error.name === 'SequelizeValidationError') {
    return res.status(400).json({
      success: false,
      message: error.errors.map((e) => e.message).join(', '),
    });
  }
  console.error(error);
  return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.' });
};

const isPositiveInt = (v) => Number.isInteger(Number(v)) && Number(v) > 0;

// Awal hari ini menurut WIB, dalam bentuk Date (UTC)
const startOfTodayWIB = () => {
  const start = Math.floor((Date.now() + WIB_OFFSET_MS) / DAY_MS) * DAY_MS - WIB_OFFSET_MS;
  return new Date(start);
};

// admin_offline hanya melihat transaksi miliknya PADA EVENT YANG DITUGASKAN kepadanya (lihat utils/penugasan.js);
// admin melihat semua transaksi offline. Dipakai di riwayat, detail, cek status, pembatalan, dan dashboard.
// Catatan: kunci [Op.and] berisi literal akses event, jadi gabungkan filter tambahan dengan helper `gabung` di bawah.
const scopeOffline = (user) =>
  user.role === 'admin_offline'
    ? { order_type: 'offline', dibuat_oleh: user.id, [Op.and]: whereAkses(user, '"Pesanan"."event_id"') }
    : { order_type: 'offline' };

const includeRelasi = [
  { model: Event, as: 'event', attributes: ['id', 'nama_event', 'tanggal', 'lokasi'] },
  { model: KategoriTiket, as: 'kategori_tiket', attributes: ['id', 'nama_kelas', 'harga', 'area'] },
  { model: User, as: 'petugas', attributes: ['id', 'nama'] },
];

// Bentuk respons satu transaksi: data pesanan + tiket (kalau lunas) + QR pembayaran (kalau menunggu Midtrans).
const bentukRespons = async (pesananId, extra = {}) => {
  const pesanan = await Pesanan.findByPk(pesananId, { include: includeRelasi });
  const data = withPembeli(pesanan);
  // Transaksi yang dibatalkan tetap menampilkan tiketnya (status 'dibatalkan', tanpa QR) supaya struk jelas.
  const tiket =
    pesanan.status_bayar === 'lunas' || pesanan.dibatalkan_pada ? await daftarTiket(pesanan.id) : [];
  const menungguBayar =
    pesanan.status_bayar === 'pending' && pesanan.metode_bayar === 'midtrans' && pesanan.payment_url;
  const payment_qr = menungguBayar
    ? await QRCode.toDataURL(pesanan.payment_url, { errorCorrectionLevel: 'M', margin: 2, width: 360 })
    : null;
  return { ...data, tiket, payment_qr, ...extra };
};

// Kirim e-tiket ke email pembeli (jika diisi). Tidak pernah melempar error: kegagalan email
// tidak boleh membatalkan transaksi yang sudah sah. Mengembalikan true | false | null (tidak ada email).
const kirimEtiketJikaAda = async (pesananId) => {
  try {
    const pesanan = await Pesanan.findByPk(pesananId, { include: includeRelasi });
    if (!pesanan || pesanan.order_type !== 'offline' || !pesanan.email_pembeli) return null;
    if (pesanan.status_bayar !== 'lunas') return null;
    const tiket = await daftarTiket(pesanan.id);
    await sendEtiketEmail({
      to: pesanan.email_pembeli,
      namaPembeli: pesanan.nama_pembeli,
      event: pesanan.event,
      kategori: pesanan.kategori_tiket,
      pesanan,
      tiket,
    });
    return true;
  } catch (error) {
    console.warn('Kirim e-tiket offline gagal:', error.message);
    return false;
  }
};

// @route   POST /api/offline/pesanan
// Header opsional: Idempotency-Key (8-64 karakter A-Z a-z 0-9 _ -)
const jualOffline = async (req, res) => {
  try {
    const { event_id, kategori_tiket_id, nama_pembeli, no_telepon, email } = req.body;
    const jumlah = Number(req.body.jumlah);
    const nama = typeof nama_pembeli === 'string' ? nama_pembeli.trim() : '';
    const metode = req.body.metode_bayar === undefined ? 'tunai' : req.body.metode_bayar;
    const idemKey = req.get('idempotency-key') || null;

    if (!isPositiveInt(event_id) || !isPositiveInt(kategori_tiket_id) || !nama) {
      throw httpError(400, 'event_id, kategori_tiket_id, jumlah, dan nama_pembeli wajib diisi.');
    }
    if (nama.length < 2 || nama.length > 100) {
      throw httpError(400, 'Nama pembeli harus 2-100 karakter.');
    }
    if (!Number.isInteger(jumlah) || jumlah < 1 || jumlah > MAX_TIKET) {
      throw httpError(400, `Jumlah tiket harus antara 1 dan ${MAX_TIKET}.`);
    }
    if (email && !/^\S+@\S+\.\S+$/.test(String(email))) {
      throw httpError(400, 'Format email tidak valid.');
    }
    if (no_telepon && !/^[0-9+\-\s]{6,20}$/.test(String(no_telepon))) {
      throw httpError(400, 'Format nomor telepon tidak valid.');
    }
    if (!METODE_BAYAR.includes(metode)) {
      throw httpError(400, `Metode bayar harus salah satu dari: ${METODE_BAYAR.join(', ')}.`);
    }
    if (idemKey !== null && !IDEMPOTENCY_REGEX.test(idemKey)) {
      throw httpError(400, 'Idempotency-Key tidak valid (8-64 karakter huruf, angka, _ atau -).');
    }
    if (metode === 'midtrans' && !midtransSiap()) {
      throw httpError(503, 'Payment gateway belum dikonfigurasi. Gunakan pembayaran tunai atau hubungi admin.');
    }

    // Opsional (env OFFLINE_WAJIB_SHIFT=true): petugas harus membuka shift kasir dulu. Default: tidak wajib.
    if (shiftWajib() && req.user.role === 'admin_offline' && !(await shiftTerbukaUser(req.user.id))) {
      throw httpError(403, 'Buka shift kasir terlebih dahulu sebelum menjual tiket.');
    }

    // Permintaan yang sama dikirim ulang (klik ganda / koneksi putus): kembalikan transaksi yang sudah ada.
    const cariDuplikat = () =>
      idemKey
        ? Pesanan.findOne({ where: { dibuat_oleh: req.user.id, idempotency_key: idemKey }, attributes: ['id'] })
        : null;
    const duplikat = await cariDuplikat();
    if (duplikat) {
      return res.status(200).json({
        success: true,
        message: 'Transaksi ini sudah dicatat sebelumnya.',
        data: await bentukRespons(duplikat.id, { diulang: true }),
      });
    }

    // Satu transaksi + row lock pada kategori tiket, supaya dua penjualan
    // bersamaan tidak membuat stok minus (oversell).
    let dibuat;
    try {
      dibuat = await sequelize.transaction(async (t) => {
        const event = await Event.findByPk(event_id, { transaction: t });
        if (!event) throw httpError(404, 'Event tidak ditemukan.');
        // Petugas hanya boleh menjual event yang ditugaskan kepadanya (admin bebas).
        await assertBolehAksesEvent(req.user, event_id, { transaction: t });
        assertEventOpenForSale(event, 'offline');

        const kategori = await KategoriTiket.findOne({
          where: { id: kategori_tiket_id, event_id },
          transaction: t,
          lock: t.LOCK.UPDATE,
        });
        if (!kategori) throw httpError(404, 'Kategori tiket tidak ditemukan.');

        const sisaKuota = kategori.kuota - kategori.terjual;
        if (jumlah > sisaKuota) {
          throw httpError(400, `Kuota tidak cukup. Sisa kuota: ${sisaKuota} tiket.`);
        }

        const tunai = metode === 'tunai';
        const pesanan = await Pesanan.create(
          {
            user_id: null,
            event_id,
            kategori_tiket_id,
            jumlah,
            total_harga: Number(kategori.harga) * jumlah,
            // Tunai: uang sudah diterima kasir → lunas. Midtrans: menunggu pembayaran di HP pembeli.
            status_bayar: tunai ? 'lunas' : 'pending',
            kode_tiket: generateKodeTiket(),
            order_type: 'offline',
            metode_bayar: metode,
            nama_pembeli: nama,
            no_telepon_pembeli: no_telepon ? String(no_telepon).trim() : null,
            email_pembeli: email ? String(email).trim() : null,
            dibuat_oleh: req.user.id,
            idempotency_key: idemKey,
          },
          { transaction: t }
        );

        if (tunai) {
          // Satu QR unik per tiket, di transaksi yang sama dengan pembuatan pesanan
          await terbitkanTiket(pesanan, t);
        } else {
          pesanan.gateway_order_id = `DRSTAR-OFF-${pesanan.id}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
          await pesanan.save({ transaction: t });
        }

        // Stok dikurangi sekarang juga (untuk Midtrans = ditahan sampai dibayar / kedaluwarsa)
        await kategori.update({ terjual: kategori.terjual + jumlah }, { transaction: t });

        return { pesanan, kategori };
      });
    } catch (error) {
      // Dua permintaan dengan kunci sama berbarengan: yang kedua kalah di indeks unik → pakai yang pertama.
      if (error.name === 'SequelizeUniqueConstraintError' && idemKey) {
        const ada = await cariDuplikat();
        if (ada) {
          return res.status(200).json({
            success: true,
            message: 'Transaksi ini sudah dicatat sebelumnya.',
            data: await bentukRespons(ada.id, { diulang: true }),
          });
        }
      }
      throw error;
    }

    const { pesanan, kategori } = dibuat;

    if (metode === 'midtrans') {
      try {
        const payment = await createSnapTransaction({
          pesanan,
          kategori,
          user: { nama, email: pesanan.email_pembeli, no_telepon: pesanan.no_telepon_pembeli },
          finishUrl: null,
          expiryMinutes: MIDTRANS_EXPIRY_MENIT,
        });
        await pesanan.update({ payment_url: payment.paymentUrl, payment_status: 'pending' });
      } catch (error) {
        // Sesi pembayaran gagal dibuat: lepaskan stok yang tadi ditahan.
        await tutupTanpaBayar(pesanan.id, 'ditolak').catch((e) => console.error('Rollback stok gagal:', e.message));
        throw error;
      }
      return res.status(201).json({
        success: true,
        message: 'Transaksi dibuat. Minta pembeli memindai QR untuk membayar non-tunai.',
        data: await bentukRespons(pesanan.id),
      });
    }

    const emailTerkirim = await kirimEtiketJikaAda(pesanan.id);
    await notifTransaksiOffline(pesanan, req.user.id).catch((error) => console.error('Notif transaksi offline gagal:', error.message));
    return res.status(201).json({
      success: true,
      message: 'Transaksi offline berhasil.',
      data: await bentukRespons(pesanan.id, { email_terkirim: emailTerkirim }),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// Gabungkan kondisi tambahan ke where milik scopeOffline tanpa menimpa literal akses event di [Op.and].
const gabung = (base, ...kondisi) => ({
  ...base,
  [Op.and]: [...(base[Op.and] || []), ...kondisi.filter(Boolean)],
});

const STATUS_RIWAYAT = ['semua', 'lunas', 'pending', 'dibatalkan', 'kadaluarsa'];

// @route   GET /api/offline/pesanan?page=1&limit=50&q=&event_id=&status=&metode=&dari=&sampai=&petugas_id=
// Pagination + filter dikerjakan di server. status: semua|lunas|pending|dibatalkan|kadaluarsa
// (transaksi void hanya muncul di "dibatalkan"). dari/sampai = YYYY-MM-DD menurut WIB. petugas_id hanya untuk admin.
const getRiwayatOffline = async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);

    const status = req.query.status === undefined || req.query.status === '' ? 'semua' : String(req.query.status);
    if (!STATUS_RIWAYAT.includes(status)) {
      throw httpError(400, `status harus salah satu dari: ${STATUS_RIWAYAT.join(', ')}.`);
    }
    const metode = req.query.metode === undefined || req.query.metode === '' ? null : String(req.query.metode);
    if (metode && !METODE_BAYAR.includes(metode)) {
      throw httpError(400, `metode harus salah satu dari: ${METODE_BAYAR.join(', ')}.`);
    }
    for (const nama of ['event_id', 'petugas_id']) {
      const v = req.query[nama];
      if (v !== undefined && v !== '' && !isPositiveInt(v)) throw httpError(400, `${nama} harus berupa angka positif.`);
    }
    const { mulai, selesai } = parseRentang(req.query.dari, req.query.sampai);
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';

    const kondisi = [];
    if (req.query.event_id) kondisi.push({ event_id: Number(req.query.event_id) });
    if (req.query.petugas_id && req.user.role === 'admin') kondisi.push({ dibuat_oleh: Number(req.query.petugas_id) });
    if (mulai || selesai) {
      kondisi.push({
        createdAt: {
          ...(mulai ? { [Op.gte]: mulai } : {}),
          ...(selesai ? { [Op.lt]: selesai } : {}),
        },
      });
    }
    if (metode) {
      // Transaksi offline lama tanpa metode dianggap tunai (sama dengan rekap dashboard).
      kondisi.push(metode === 'tunai' ? { [Op.or]: [{ metode_bayar: 'tunai' }, { metode_bayar: null }] } : { metode_bayar: 'midtrans' });
    }
    if (status === 'dibatalkan') kondisi.push({ dibatalkan_pada: { [Op.ne]: null } });
    else if (status !== 'semua') kondisi.push({ status_bayar: status, dibatalkan_pada: null });
    if (q) {
      const pola = `%${escapeLike(q)}%`;
      kondisi.push({
        [Op.or]: [
          ...(/^\d{1,9}$/.test(q) ? [{ id: Number(q) }] : []),
          { nama_pembeli: { [Op.iLike]: pola } },
          { email_pembeli: { [Op.iLike]: pola } },
          { no_telepon_pembeli: { [Op.iLike]: pola } },
          { kode_tiket: { [Op.iLike]: pola } },
          { '$event.nama_event$': { [Op.iLike]: pola } },
        ],
      });
    }

    const { count, rows } = await Pesanan.findAndCountAll({
      where: gabung(scopeOffline(req.user), ...kondisi),
      include: includeRelasi,
      order: [['created_at', 'DESC'], ['id', 'DESC']],
      limit,
      offset: (page - 1) * limit,
    });

    return res.status(200).json({
      success: true,
      total: count,
      page,
      limit,
      total_halaman: Math.max(Math.ceil(count / limit), 1),
      data: rows.map(withPembeli),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   GET /api/offline/event
// Event yang boleh dijual petugas yang login: aktif, belum lewat hari acara, dan (untuk admin_offline) ditugaskan
// kepadanya atau belum punya petugas (lihat utils/penugasan.js). Bentuk datanya sama dengan GET /api/event.
const getEventLoket = async (req, res) => {
  try {
    const events = await Event.findAll({
      where: gabung(
        { status: 'aktif', tanggal: { [Op.gte]: startOfTodayWIB() } },
        ...whereAkses(req.user, '"Event"."id"')
      ),
      include: [
        { model: Artis, as: 'artis', attributes: ['id', 'nama', 'foto', 'genre'] },
        { model: KategoriTiket, as: 'kategori_tiket' },
      ],
      order: [['tanggal', 'ASC']],
    });
    return res.status(200).json({ success: true, total: events.length, data: events.map((e) => normalizeEvent(e)) });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   GET /api/offline/pesanan/:id
const getDetailOffline = async (req, res) => {
  try {
    if (!isPositiveInt(req.params.id)) {
      throw httpError(404, 'Transaksi tidak ditemukan.');
    }

    const pesanan = await Pesanan.findOne({
      where: { id: req.params.id, ...scopeOffline(req.user) },
      attributes: ['id'],
    });
    if (!pesanan) throw httpError(404, 'Transaksi tidak ditemukan.');

    return res.status(200).json({ success: true, data: await bentukRespons(pesanan.id) });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   GET /api/offline/pesanan/:id/status
// Dipanggil FE (polling) saat menunggu pembayaran Midtrans. Menanyakan status ke Midtrans langsung,
// jadi tetap jalan walau webhook belum sampai (mis. server lokal) dan menutup pesanan yang kedaluwarsa.
const cekStatusOffline = async (req, res) => {
  try {
    if (!isPositiveInt(req.params.id)) throw httpError(404, 'Transaksi tidak ditemukan.');

    const pesanan = await Pesanan.findOne({
      where: { id: req.params.id, ...scopeOffline(req.user) },
    });
    if (!pesanan) throw httpError(404, 'Transaksi tidak ditemukan.');

    let barusanLunas = false;
    if (pesanan.status_bayar === 'pending' && pesanan.metode_bayar === 'midtrans' && pesanan.gateway_order_id) {
      const status = await getTransactionStatus(pesanan.gateway_order_id);
      if (status) {
        if (Number(status.gross_amount) !== Number(pesanan.total_harga)) {
          throw httpError(409, 'Nominal pembayaran di payment gateway tidak cocok dengan transaksi.');
        }
        const hasil = await terapkanStatusGateway(pesanan.id, status.transaction_status, status.fraud_status);
        barusanLunas = hasil.barusanLunas;
        if (hasil.hasil !== 'tetap') await pesanan.reload();
        if (pesanan.status_bayar !== 'pending' || barusanLunas) {
          await pesanan.update({ payment_status: status.transaction_status });
        }
      } else {
        // Midtrans belum mengenal order ini (pembeli belum memilih metode). Kalau sudah lewat masa berlaku → tutup.
        const umurMenit = (Date.now() - new Date(pesanan.createdAt).getTime()) / 60000;
        if (umurMenit > MIDTRANS_EXPIRY_MENIT + 2) {
          await tutupTanpaBayar(pesanan.id, 'kadaluarsa').catch(() => {});
        }
      }
    }

    const emailTerkirim = barusanLunas ? await kirimEtiketJikaAda(pesanan.id) : undefined;
    return res.status(200).json({
      success: true,
      data: await bentukRespons(pesanan.id, emailTerkirim === undefined ? {} : { email_terkirim: emailTerkirim }),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   POST /api/offline/pesanan/:id/batal   body: { alasan }
// Void transaksi: stok kembali, semua tiket dibatalkan (QR tidak lolos scan), tercatat siapa/kapan/mengapa (pesanan + audit_log).
// Transaksi yang sudah lunas dan dibayar lewat Midtrans (hanya admin) langsung dimintakan refund ke Midtrans; hasilnya
// tersimpan di pesanan.refund_status (lihat services/refundService.js).
const batalkanOffline = async (req, res) => {
  try {
    if (!isPositiveInt(req.params.id)) throw httpError(404, 'Transaksi tidak ditemukan.');

    const alasan = typeof req.body.alasan === 'string' ? req.body.alasan.trim() : '';
    if (alasan.length < 3 || alasan.length > 200) {
      throw httpError(400, 'Alasan pembatalan wajib diisi (3-200 karakter).');
    }

    let orderIdMidtrans = null;
    let perluRefundGateway = false;

    await sequelize.transaction(async (t) => {
      const pesanan = await Pesanan.findOne({
        where: { id: req.params.id, ...scopeOffline(req.user) },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!pesanan) throw httpError(404, 'Transaksi tidak ditemukan.');
      if (pesanan.dibatalkan_pada) throw httpError(409, 'Transaksi ini sudah dibatalkan.');

      const catatBatal = {
        dibatalkan_oleh: req.user.id,
        dibatalkan_pada: new Date(),
        alasan_batal: alasan,
      };

      if (pesanan.status_bayar === 'pending') {
        // Belum dibayar (menunggu Midtrans): tutup + kembalikan stok. Status akhir 'ditolak'.
        orderIdMidtrans = pesanan.gateway_order_id;
        await tutupTanpaBayar(pesanan.id, 'ditolak', { transaction: t });
        await Pesanan.update(catatBatal, { where: { id: pesanan.id }, transaction: t });
        await catat(
          req,
          {
            aksi: 'pesanan.batal_offline',
            entitas: 'pesanan',
            entitas_id: pesanan.id,
            ringkasan: `Membatalkan transaksi offline #${pesanan.id} yang belum dibayar (${rupiah(pesanan.total_harga)}). Alasan: ${alasan}`,
            sebelum: { status_bayar: 'pending' },
            sesudah: { status_bayar: 'ditolak' },
          },
          { transaction: t }
        );
        return;
      }

      if (pesanan.status_bayar !== 'lunas') {
        throw httpError(409, 'Transaksi ini sudah ditutup dan tidak bisa dibatalkan.');
      }

      if (req.user.role !== 'admin') {
        if (pesanan.metode_bayar === 'midtrans') {
          throw httpError(
            403,
            'Transaksi non-tunai yang sudah lunas hanya bisa dibatalkan oleh admin (dana dikembalikan lewat payment gateway).'
          );
        }
        const umurJam = (Date.now() - new Date(pesanan.createdAt).getTime()) / 3600000;
        if (umurJam > BATAL_JENDELA_JAM) {
          throw httpError(
            403,
            `Pembatalan oleh petugas hanya bisa dalam ${BATAL_JENDELA_JAM} jam setelah transaksi. Hubungi admin.`
          );
        }
      }

      // Kuota kembali, tiket dibatalkan, dan refund dicatat (tunai: uang kembali dari laci; Midtrans: refund gateway)
      const lewatGateway = pesanan.metode_bayar === 'midtrans';
      await batalkanPesananLunas(pesanan, t, {
        aktorId: req.user.id,
        alasan: validasiAlasan(alasan),
        refundStatus: lewatGateway ? 'menunggu' : 'tunai',
      });
      perluRefundGateway = lewatGateway;

      await catat(
        req,
        {
          aksi: 'pesanan.batal_offline',
          entitas: 'pesanan',
          entitas_id: pesanan.id,
          ringkasan: `Membatalkan transaksi offline #${pesanan.id} yang sudah lunas (${rupiah(pesanan.total_harga)}, ${pesanan.metode_bayar === 'midtrans' ? 'Non-tunai' : 'tunai'}). Alasan: ${alasan}`,
          sebelum: { status_bayar: 'lunas' },
          sesudah: { status_bayar: 'ditolak', refund_status: pesanan.refund_status },
        },
        { transaction: t }
      );
    });

    // Tutup sesi pembayaran di Midtrans supaya QR yang sudah tampil tidak bisa dibayar lagi (best effort).
    if (orderIdMidtrans) await cancelTransaction(orderIdMidtrans);

    // Transaksi Midtrans yang sudah lunas: minta refund ke Midtrans setelah pembatalan tersimpan.
    if (perluRefundGateway) await prosesRefundGateway(Number(req.params.id), req);

    const akhir = await Pesanan.findByPk(Number(req.params.id), { attributes: ['refund_status'] });
    const perluRefundManual = ['menunggu', 'manual'].includes(akhir.refund_status);
    const message =
      akhir.refund_status === 'berhasil'
        ? 'Transaksi dibatalkan dan dana sudah dikembalikan lewat payment gateway.'
        : akhir.refund_status === 'menunggu'
          ? 'Transaksi dibatalkan. Refund ke payment gateway belum terkonfirmasi; coba lagi dari menu Pesanan admin, atau kembalikan dana manual lewat dashboard payment gateway.'
          : akhir.refund_status === 'manual'
            ? 'Transaksi dibatalkan. Dana pembeli harus dikembalikan manual lewat dashboard payment gateway; tandai selesai di menu Pesanan admin setelahnya.'
            : 'Transaksi dibatalkan dan stok dikembalikan.';

    return res.status(200).json({
      success: true,
      message,
      data: await bentukRespons(Number(req.params.id), { perlu_refund_manual: perluRefundManual }),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   GET /api/offline/dashboard
const getDashboardOffline = async (req, res) => {
  try {
    const where = { ...scopeOffline(req.user), status_bayar: 'lunas' };
    const hariIni = { ...where, createdAt: { [Op.gte]: startOfTodayWIB() } };

    const [transaksiHariIni, tiketHariIni, pendapatanHariIni, totalTransaksi, terbaru, rekapMetode, batalHariIni, menunggu] =
      await Promise.all([
        Pesanan.count({ where: hariIni }),
        Pesanan.sum('jumlah', { where: hariIni }),
        Pesanan.sum('total_harga', { where: hariIni }),
        Pesanan.count({ where }),
        Pesanan.findAll({
          where: scopeOffline(req.user),
          include: includeRelasi,
          order: [['created_at', 'DESC']],
          limit: 5,
        }),
        // Rekap kas per metode (transaksi offline lama tanpa metode dianggap tunai)
        Pesanan.findAll({
          where: hariIni,
          attributes: [
            [fn('COALESCE', col('metode_bayar'), 'tunai'), 'metode'],
            [fn('COUNT', col('id')), 'transaksi'],
            [fn('SUM', col('jumlah')), 'tiket'],
            [fn('SUM', col('total_harga')), 'pendapatan'],
          ],
          group: [fn('COALESCE', col('metode_bayar'), 'tunai')],
          raw: true,
        }),
        Pesanan.count({
          where: { ...scopeOffline(req.user), dibatalkan_pada: { [Op.gte]: startOfTodayWIB() } },
        }),
        Pesanan.count({ where: { ...scopeOffline(req.user), status_bayar: 'pending' } }),
      ]);

    const rekap = { tunai: { transaksi: 0, tiket: 0, pendapatan: 0 }, midtrans: { transaksi: 0, tiket: 0, pendapatan: 0 } };
    for (const row of rekapMetode) {
      rekap[row.metode] = {
        transaksi: Number(row.transaksi),
        tiket: Number(row.tiket || 0),
        pendapatan: Number(row.pendapatan || 0),
      };
    }

    return res.status(200).json({
      success: true,
      data: {
        ringkasan: {
          penjualan_hari_ini: transaksiHariIni,
          tiket_terjual_hari_ini: Number(tiketHariIni || 0),
          total_transaksi_offline: totalTransaksi,
          pendapatan_hari_ini: Number(pendapatanHariIni || 0),
          dibatalkan_hari_ini: batalHariIni,
          menunggu_pembayaran: menunggu,
        },
        rekap_metode_hari_ini: rekap,
        transaksi_terbaru: terbaru.map(withPembeli),
      },
    });
  } catch (error) {
    return handleError(res, error);
  }
};

module.exports = {
  jualOffline,
  getRiwayatOffline,
  getEventLoket,
  getDetailOffline,
  cekStatusOffline,
  batalkanOffline,
  getDashboardOffline,
  kirimEtiketJikaAda,
};
