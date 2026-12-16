const { Op, fn, col, where: sqlWhere } = require('sequelize');
const { sequelize, Pesanan, Event, KategoriTiket, User, CekPesananOtp } = require('../models');
const crypto = require('crypto');
const fs = require('fs');
const { withPembeli, untukPelanggan } = require('../utils/pesananFormat');
const { konfirmasiLunas, tutupTanpaBayar, kadaluarsakanJikaLewat } = require('../services/pembayaranService');
const { hitungBatasBayar } = require('../utils/batasBayar');
const { daftarTiket } = require('../services/tiketService');
const {
  createSnapTransaction,
  getTransactionStatus,
  cancelTransaction,
  isConfigured,
  verifyNotification,
} = require('../services/midtransService');
const { catat, rupiah } = require('../services/auditService');
const { ajukanRefundOnline, tandaiRefundSelesai, tanganiNotifikasiRefund } = require('../services/refundService');
const { assertEventOpenForSale } = require('../utils/eventSales');
const { sendCekPesananOtpEmail } = require('../services/emailService');
const {
  OTP_LENGTH,
  OTP_EXPIRY_MINUTES,
  MAX_ATTEMPTS,
  generateOtp,
  hashOtp,
  compareOtp,
  getExpiryDate,
} = require('../utils/otp');

// Import notifikasi service
const {
  notifPesananDiterima,
  notifPesananDitolak,
  notifPesananBaru,
  notifPembayaranLunas,
} = require('../services/notifikasiService');

const {
  normalisasiEmail,
  normalisasiTelepon,
  emailValid,
  teleponValid,
  kunciKontak,
  kontakCocok,
  formatHasilPembelian,
} = require('../utils/cekPembelian');

// Generate kode tiket unik
const generateKodeTiket = () => {
  return 'TKT-' + crypto.randomBytes(4).toString('hex').toUpperCase();
};

// @desc    Buat pesanan tiket baru
// @route   POST /api/pesanan
// @access  Pelanggan
const httpError = (status, message) => {
  const err = new Error(message);
  err.status = status;
  return err;
};

const buatPesanan = async (req, res) => {
  try {
    if (!isConfigured()) {
      return res.status(503).json({
        success: false,
        message: 'Payment gateway belum dikonfigurasi. Silakan hubungi admin.',
      });
    }

    const { event_id, kategori_tiket_id } = req.body;
    const jumlah = Number(req.body.jumlah);

    if (!event_id || !kategori_tiket_id || !Number.isInteger(jumlah) || jumlah < 1) {
      return res.status(400).json({
        success: false,
        message: 'event_id, kategori_tiket_id, dan jumlah wajib diisi.',
      });
    }

    // Satu transaksi + row lock, supaya pembelian bersamaan tidak membuat stok minus
    const pesanan = await sequelize.transaction(async (t) => {
      const event = await Event.findByPk(event_id, { transaction: t });
      if (!event) throw httpError(404, 'Event tidak ditemukan.');
      // Aturan yang sama dengan penjualan offline: status 'aktif' dan belum lewat hari acara (WIB)
      assertEventOpenForSale(event, 'online');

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

      const dibuat = await Pesanan.create(
        {
          user_id: req.user.id,
          event_id,
          kategori_tiket_id,
          jumlah,
          total_harga: Number(kategori.harga) * jumlah,
          kode_tiket: generateKodeTiket(),
          status_bayar: 'pending',
          order_type: 'online',
        },
        { transaction: t }
      );

      await kategori.update({ terjual: kategori.terjual + jumlah }, { transaction: t });

      dibuat.gateway_order_id = `DRSTAR-${dibuat.id}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      await dibuat.save({ transaction: t });

      return { pesanan: dibuat, kategori };
    });

    const user = await User.findByPk(req.user.id, {
      attributes: ['id', 'nama', 'email', 'no_telepon'],
    });
    if (!user) throw httpError(404, 'Data pembeli tidak ditemukan.');

    // Catat pesanan baru untuk admin segera setelah data pesanan atomik tersimpan.
    // Kegagalan notifikasi tidak boleh membatalkan pesanan/pembayaran yang sah.
    await notifPesananBaru(pesanan.pesanan).catch((error) => console.error('Notif pesanan baru gagal:', error.message));

    try {
      const payment = await createSnapTransaction({
        pesanan: pesanan.pesanan,
        kategori: pesanan.kategori,
        user,
      });
      await pesanan.pesanan.update({
        payment_url: payment.paymentUrl,
        payment_status: 'pending',
      });
    } catch (error) {
      await tutupTanpaBayar(pesanan.pesanan.id, 'ditolak');
      throw error;
    }

    return res.status(201).json({
      success: true,
      message: 'Pesanan berhasil dibuat. Lanjutkan pembayaran melalui pembayaran online.',
      data: pesanan.pesanan,
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    if (error.name === 'SequelizeValidationError') {
      return res.status(400).json({
        success: false,
        message: error.errors.map((e) => e.message).join(', '),
      });
    }
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

// @desc    Upload bukti pembayaran
// @route   POST /api/pesanan/:id/bayar
// @access  Pelanggan
const uploadBuktiBayar = async (req, res) => {
  try {
    const pesanan = await Pesanan.findOne({
      where: {
        id: req.params.id,
        user_id: req.user.id,
      },
    });

    if (!pesanan) {
      return res.status(404).json({
        success: false,
        message: 'Pesanan tidak ditemukan.',
      });
    }

    if (pesanan.status_bayar !== 'pending') {
      return res.status(400).json({
        success: false,
        message:
          'Hanya pesanan berstatus pending yang bisa upload bukti bayar.',
      });
    }

    if (pesanan.gateway_order_id) {
      return res.status(400).json({
        success: false,
        message: 'Pesanan ini menggunakan pembayaran online. Selesaikan pembayaran melalui pembayaran online.',
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'File bukti pembayaran wajib diupload.',
      });
    }

    await pesanan.update({
      bukti_bayar: req.file.path,
    });

    // Bukti bayar membutuhkan tindakan admin; jenis khusus membuat prioritasnya jelas.
    await notifPesananBaru(pesanan, { source: 'payment-proof' });

    return res.status(200).json({
      success: true,
      message:
        'Bukti pembayaran berhasil diupload. Menunggu verifikasi admin.',
      data: pesanan,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

// @desc    Notifikasi pembayaran dari Midtrans
// @route   POST /api/pesanan/webhook/midtrans
// @access  Public (signature diverifikasi dengan Server Key)
const midtransNotification = async (req, res) => {
  try {
    const notification = req.body;
    if (!verifyNotification(notification)) {
      return res.status(401).json({ success: false, message: 'Signature notifikasi tidak valid.' });
    }

    const pesanan = await Pesanan.findOne({
      where: { gateway_order_id: notification.order_id },
    });
    if (!pesanan) {
      console.warn('Midtrans notification references an unknown order:', notification.order_id);
      return res.status(404).json({ success: false, message: 'Pesanan tidak ditemukan.' });
    }

    if (Number(notification.gross_amount) !== Number(pesanan.total_harga)) {
      return res.status(400).json({ success: false, message: 'Nominal pembayaran tidak cocok.' });
    }

    const status = notification.transaction_status;
    const fraudAccepted = notification.fraud_status === 'accept';

    if (
      (status === 'settlement' || (status === 'capture' && fraudAccepted)) &&
      pesanan.status_bayar === 'pending'
    ) {
      const { sudahLunas } = await konfirmasiLunas(pesanan.id);
      
      // Kirim notifikasi ke user bahwa pembayaran berhasil
      if (!sudahLunas && pesanan.order_type === 'online') {
        await notifPembayaranLunas(pesanan);
      }
      
      // Pembelian di loket (offline) yang dibayar lewat Midtrans: kirim e-tiket ke email pembeli (jika diisi).
      if (!sudahLunas && pesanan.order_type === 'offline') {
        require('./offlineController').kirimEtiketJikaAda(pesanan.id).catch(() => {});
      }
    } else if (status === 'expire' && pesanan.status_bayar === 'pending') {
      await tutupTanpaBayar(pesanan.id, 'kadaluarsa');
    } else if (
      (status === 'cancel' || status === 'deny') &&
      pesanan.status_bayar === 'pending'
    ) {
      await tutupTanpaBayar(pesanan.id, 'ditolak');
    } else if (status === 'refund' || status === 'partial_refund') {
      // Refund dari dashboard Midtrans / konfirmasi refund yang kita minta (lihat services/refundService.js)
      await tanganiNotifikasiRefund(pesanan.id, notification);
    }

    if (pesanan.status_bayar !== 'lunas' || status === 'settlement' || status === 'capture') {
      await pesanan.update({ payment_status: status });
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('midtransNotification error:', error.message);
    return res.status(error.status || 500).json({
      success: false,
      message: error.status ? error.message : 'Notifikasi pembayaran gagal diproses.',
    });
  }
};

// @desc    Verifikasi pembayaran (admin)
// @route   PATCH /api/pesanan/:id/verifikasi   body: { aksi: 'setujui' | 'tolak', catatan? }
// @access  Admin
// Perubahan status + penerbitan tiket dilakukan atomik di pembayaranService. Siapa yang memutuskan, kapan, dan catatannya
// disimpan di pesanan (diverifikasi_oleh/pada) DAN di audit_log, dalam transaksi yang sama.
// Pesanan Midtrans yang disetujui padahal Midtrans belum mencatat pembayarannya (uang belum tentu masuk) wajib disertai
// catatan alasan, dan ditandai sebagai "override" di audit.
const verifikasiPembayaran = async (req, res) => {
  try {
    const { aksi } = req.body || {};

    if (!aksi || !['setujui', 'tolak'].includes(aksi)) {
      return res.status(400).json({
        success: false,
        message: 'aksi wajib diisi: "setujui" atau "tolak".',
      });
    }
    if (!/^\d+$/.test(String(req.params.id))) {
      return res.status(404).json({ success: false, message: 'Pesanan tidak ditemukan.' });
    }
    const id = Number(req.params.id);
    const catatan = typeof req.body.catatan === 'string' ? req.body.catatan.trim().slice(0, 300) : '';

    const awal = await Pesanan.findByPk(id);
    if (!awal) throw httpError(404, 'Pesanan tidak ditemukan.');

    let overrideGateway = false;
    if (aksi === 'setujui' && awal.status_bayar === 'pending' && awal.gateway_order_id) {
      let dibayar = false;
      let alasanTakTerkonfirmasi = 'Payment gateway belum mencatat pembayaran untuk pesanan ini';
      try {
        const statusGateway = await getTransactionStatus(awal.gateway_order_id);
        dibayar =
          Boolean(statusGateway) &&
          (statusGateway.transaction_status === 'settlement' ||
            (statusGateway.transaction_status === 'capture' && statusGateway.fraud_status === 'accept'));
        if (statusGateway && !dibayar) {
          alasanTakTerkonfirmasi = `Payment gateway mencatat status "${statusGateway.transaction_status}" untuk pesanan ini`;
        }
      } catch (error) {
        alasanTakTerkonfirmasi = 'Status pembayaran di payment gateway tidak bisa dicek saat ini';
      }
      if (!dibayar) {
        if (catatan.length < 5) {
          throw httpError(
            400,
            `${alasanTakTerkonfirmasi}. Jika tetap ingin menyetujui, isi catatan alasan (min. 5 karakter); keputusan ini akan tercatat atas nama Anda.`
          );
        }
        overrideGateway = true;
      }
    }

    const hasil = await sequelize.transaction(async (t) => {
      const h =
        aksi === 'setujui'
          ? await konfirmasiLunas(id, { transaction: t })
          : await tutupTanpaBayar(id, 'ditolak', { transaction: t });
      if (h.sudahLunas) return h;

      await h.pesanan.update(
        { diverifikasi_oleh: req.user.id, diverifikasi_pada: new Date(), catatan_verifikasi: catatan || null },
        { transaction: t }
      );
      await catat(
        req,
        {
          aksi: aksi === 'setujui' ? 'pesanan.verifikasi_setujui' : 'pesanan.verifikasi_tolak',
          entitas: 'pesanan',
          entitas_id: id,
          ringkasan:
            `${aksi === 'setujui' ? 'Menyetujui' : 'Menolak'} pembayaran pesanan #${id} ` +
            `(${rupiah(h.pesanan.total_harga)}, ${h.pesanan.jumlah} tiket)` +
            (overrideGateway ? ' TANPA pembayaran tercatat di payment gateway (override)' : '') +
            (catatan ? `. Catatan: ${catatan}` : ''),
          sebelum: { status_bayar: 'pending' },
          sesudah: {
            status_bayar: aksi === 'setujui' ? 'lunas' : 'ditolak',
            override_gateway: overrideGateway,
          },
        },
        { transaction: t }
      );
      return h;
    });

    // Panggilan berulang pada pesanan yang sudah lunas: tidak membuat tiket baru
    if (hasil.sudahLunas) {
      return res.status(400).json({
        success: false,
        message: 'Pesanan ini sudah diverifikasi sebelumnya.',
      });
    }

    // Pesanan ditolak tetapi sesi pembayaran Midtrans masih terbuka: tutup supaya pembeli tidak bisa membayar
    // pesanan yang sudah ditolak (uang masuk tanpa tiket). Best effort.
    if (aksi === 'tolak' && awal.gateway_order_id) await cancelTransaction(awal.gateway_order_id);

    const pesanan = await Pesanan.findByPk(id, {
      include: [
        { model: Event, as: 'event', attributes: ['nama_event', 'tanggal', 'lokasi'] },
        { model: KategoriTiket, as: 'kategori_tiket', attributes: ['nama_kelas'] },
        { model: User, as: 'user', attributes: ['nama', 'email'] },
        { model: User, as: 'verifikator', attributes: ['id', 'nama'] },
      ],
    });

    const data = pesanan.toJSON();
    data.tiket = aksi === 'setujui' ? await daftarTiket(pesanan.id, { sertakanQr: false }) : [];

    // Kirim notifikasi ke user
    if (aksi === 'setujui') {
      await notifPesananDiterima(pesanan);
    } else {
      await notifPesananDitolak(pesanan, catatan);
    }

    return res.status(200).json({
      success: true,
      message:
        aksi === 'setujui'
          ? 'Pembayaran berhasil diverifikasi. Tiket sudah aktif.'
          : 'Pembayaran ditolak.',
      data,
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    console.error('verifikasiPembayaran error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
    });
  }
};

// @desc    Refund pesanan online yang sudah lunas (admin): pesanan dibatalkan, kuota kembali, tiket dibatalkan,
//          lalu dana dikembalikan lewat Midtrans. Jika refund ke gateway belum terkonfirmasi, panggilan yang sama
//          (tanpa alasan baru) mengulang permintaan.
// @route   POST /api/pesanan/:id/refund   body: { alasan }
// @access  Admin
const refundPesanan = async (req, res) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) throw httpError(404, 'Pesanan tidak ditemukan.');
    const pesanan = await ajukanRefundOnline(Number(req.params.id), { alasan: (req.body || {}).alasan, req });

    const pesan = {
      berhasil: 'Pesanan dibatalkan dan dana sudah dikembalikan lewat payment gateway.',
      menunggu: 'Pesanan dibatalkan. Refund ke payment gateway belum terkonfirmasi; coba lagi dari daftar pesanan.',
      manual: 'Pesanan dibatalkan. Dana harus dikembalikan manual; tandai selesai setelah dana dikembalikan.',
    }[pesanan.refund_status];

    return res.status(200).json({
      success: true,
      message: pesan || 'Pesanan dibatalkan.',
      data: await Pesanan.findByPk(pesanan.id, {
        include: [
          { model: User, as: 'pembatal', attributes: ['id', 'nama'] },
          { model: User, as: 'pengembali', attributes: ['id', 'nama'] },
        ],
      }),
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, message: error.message });
    console.error('refundPesanan error:', error.message);
    return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.' });
  }
};

// @desc    Tandai refund yang menunggu/manual sebagai selesai (dana sudah dikembalikan lewat cara lain)
// @route   POST /api/pesanan/:id/refund/selesai   body: { referensi, catatan? }
// @access  Admin
const selesaikanRefund = async (req, res) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) throw httpError(404, 'Pesanan tidak ditemukan.');
    const body = req.body || {};
    const pesanan = await tandaiRefundSelesai(Number(req.params.id), {
      referensi: body.referensi,
      catatan: body.catatan,
      req,
    });
    return res.status(200).json({
      success: true,
      message: 'Refund ditandai selesai.',
      data: await Pesanan.findByPk(pesanan.id, {
        include: [{ model: User, as: 'pengembali', attributes: ['id', 'nama'] }],
      }),
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, message: error.message });
    console.error('selesaikanRefund error:', error.message);
    return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.' });
  }
};

// @desc    Riwayat pesanan milik pelanggan yang login
// @route   GET /api/pesanan/riwayat
// @access  Pelanggan
const getRiwayatPesanan = async (req, res) => {
  try {
    const pesanan = await Pesanan.findAll({
      where: {
        user_id: req.user.id,
      },
      include: [
        {
          model: Event,
          as: 'event',
          attributes: [
            'id',
            'nama_event',
            'tanggal',
            'lokasi',
            'image_url',
            'status',
          ],
          include: [
            {
              model: require('../models/Artis'),
              as: 'artis',
              attributes: ['nama'],
            },
          ],
        },
        {
          model: KategoriTiket,
          as: 'kategori_tiket',
          attributes: ['nama_kelas', 'harga'],
        },
      ],
      order: [['created_at', 'DESC']],
    });

    // Pesanan yang sudah lewat batas bayar ditutup (status -> kadaluarsa) sebelum dikirim ke FE.
    const data = [];
    for (const item of pesanan) {
      if (await kadaluarsakanJikaLewat(item)) await item.reload();
      const json = untukPelanggan(item.toJSON());
      const batas = hitungBatasBayar(item);
      json.batas_bayar = batas ? batas.toISOString() : null;
      data.push(json);
    }

    return res.status(200).json({
      success: true,
      total: data.length,
      server_time: new Date().toISOString(),
      data,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

// @desc    Detail satu pesanan (pelanggan)
// @route   GET /api/pesanan/:id
// @access  Pelanggan
const getDetailPesanan = async (req, res) => {
  try {
    const pesanan = await Pesanan.findOne({
      where: {
        id: req.params.id,
        user_id: req.user.id,
      },
      include: [
        {
          model: Event,
          as: 'event',
        },
        {
          model: KategoriTiket,
          as: 'kategori_tiket',
        },
      ],
    });

    if (!pesanan) {
      return res.status(404).json({
        success: false,
        message: 'Pesanan tidak ditemukan.',
      });
    }

    if (await kadaluarsakanJikaLewat(pesanan)) await pesanan.reload();

    const data = untukPelanggan(pesanan.toJSON());
    data.tiket = pesanan.status_bayar === 'lunas' ? await daftarTiket(pesanan.id) : [];
    const batas = hitungBatasBayar(pesanan);
    data.batas_bayar = batas ? batas.toISOString() : null;

    return res.status(200).json({
      success: true,
      server_time: new Date().toISOString(),
      data,
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

// @desc    Semua pesanan (admin)
// @route   GET /api/pesanan
// @access  Admin
const getAllPesanan = async (req, res) => {
  try {
    // Filter berdasarkan order_type jika diberikan
    const where = {};

    if (['online', 'offline'].includes(req.query.order_type)) {
      where.order_type = req.query.order_type;
    }

    const pesanan = await Pesanan.findAll({
      where,
      include: [
        {
          model: User,
          as: 'user',
          attributes: ['id', 'nama', 'email', 'no_telepon'],
        },
        {
          model: Event,
          as: 'event',
          attributes: ['id', 'nama_event', 'tanggal', 'lokasi'],
        },
        {
          model: KategoriTiket,
          as: 'kategori_tiket',
          attributes: ['nama_kelas', 'harga', 'area'],
        },
        // Petugas loket untuk transaksi offline (null untuk pesanan online)
        {
          model: User,
          as: 'petugas',
          attributes: ['id', 'nama'],
        },
        // Siapa yang menyetujui/menolak pembayaran, membatalkan, dan mengembalikan dana
        { model: User, as: 'verifikator', attributes: ['id', 'nama'] },
        { model: User, as: 'pembatal', attributes: ['id', 'nama'] },
        { model: User, as: 'pengembali', attributes: ['id', 'nama'] },
      ],
      order: [['created_at', 'DESC']],
    });

    return res.status(200).json({
      success: true,
      total: pesanan.length,
      data: pesanan.map(withPembeli),
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

// ===== CEK PEMBELIAN TANPA LOGIN (verifikasi OTP) =====

const MAX_PESANAN_CEK = 20;

// Baca & validasi email / nomor HP dari body. Mengembalikan { error } atau { email, telepon }.
const bacaKontakCek = (body = {}) => {
  const emailMentah = typeof body.email === 'string' ? body.email.trim() : '';
  const teleponMentah =
    body.no_telepon === undefined || body.no_telepon === null ? '' : String(body.no_telepon).trim();

  if (!emailMentah && !teleponMentah) return { error: 'Email atau nomor HP wajib diisi.' };
  if (emailMentah && teleponMentah) return { error: 'Gunakan salah satu: email atau nomor HP.' };

  const email = normalisasiEmail(emailMentah);
  const telepon = normalisasiTelepon(teleponMentah);
  if (emailMentah && !emailValid(email)) return { error: 'Format email tidak valid.' };
  if (teleponMentah && !teleponValid(telepon)) return { error: 'Format nomor HP tidak valid.' };

  return { email, telepon };
};

// Semua pesanan yang kontak pembelinya cocok (akun pembeli online atau data pembeli offline).
const cariPesananByKontak = async ({ email, telepon }) => {
  let kondisi;
  if (email) {
    kondisi = {
      [Op.or]: [
        sqlWhere(fn('lower', col('user.email')), email),
        sqlWhere(fn('lower', col('Pesanan.email_pembeli')), email),
      ],
    };
  } else {
    // 0812xxx -> cocokkan juga dengan 62812xxx dan 812xxx; tanda baca/spasi diabaikan
    const inti = telepon.slice(1);
    const varian = [`0${inti}`, `62${inti}`, inti];
    const digits = (kolom) =>
      sqlWhere(fn('regexp_replace', col(kolom), '[^0-9]', '', 'g'), { [Op.in]: varian });
    kondisi = { [Op.or]: [digits('user.no_telepon'), digits('Pesanan.no_telepon_pembeli')] };
  }

  const rows = await Pesanan.findAll({
    where: kondisi,
    include: [
      { model: User, as: 'user', attributes: ['id', 'nama', 'email', 'no_telepon'] },
      { model: Event, as: 'event', attributes: ['id', 'nama_event', 'tanggal', 'lokasi', 'status'] },
      { model: KategoriTiket, as: 'kategori_tiket', attributes: ['id', 'nama_kelas', 'harga'] },
    ],
    order: [['createdAt', 'DESC']],
    limit: MAX_PESANAN_CEK,
  });

  // Pengaman tambahan: cocokkan ulang di JavaScript dengan aturan normalisasi yang sama.
  return rows.filter((p) => kontakCocok(p, { email, telepon }));
};

// @desc    Kirim OTP cek pesanan ke email pembeli (tanpa login)
// @route   POST /api/pesanan/cek/kirim-otp
// @access  Publik (dibatasi rate limiter)
const kirimOtpCekPembelian = async (req, res) => {
  try {
    const kontak = bacaKontakCek(req.body);
    if (kontak.error) {
      return res.status(400).json({ success: false, message: kontak.error });
    }

    const pesananList = await cariPesananByKontak(kontak);

    // Email tujuan: email yang diketik, atau (jika cari lewat nomor HP) email yang tersimpan di pesanan.
    const emailTujuan =
      kontak.email ||
      pesananList
        .map((p) => (p.user && p.user.email) || p.email_pembeli)
        .find(Boolean);

    if (pesananList.length > 0 && emailTujuan) {
      const kunci = kunciKontak(kontak);

      // Nonaktifkan OTP lama yang belum dipakai untuk kontak ini.
      await CekPesananOtp.update({ is_used: true }, { where: { kontak: kunci, is_used: false } });

      const otp = generateOtp();
      await CekPesananOtp.create({
        kontak: kunci,
        email_tujuan: emailTujuan,
        otp_hash: await hashOtp(otp),
        expires_at: getExpiryDate(),
      });

      await sendCekPesananOtpEmail({ to: emailTujuan, otp, expiryMinutes: OTP_EXPIRY_MINUTES });
    }

    // Balasan sama untuk semua kasus, supaya orang luar tidak bisa menebak email/nomor yang terdaftar.
    return res.status(200).json({
      success: true,
      message: 'Jika ada pesanan yang cocok, kode OTP telah dikirim ke email pembeli.',
      data: { otp_length: OTP_LENGTH, berlaku_menit: OTP_EXPIRY_MINUTES },
    });
  } catch (error) {
    console.error('kirimOtpCekPembelian error:', error.message);
    return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.' });
  }
};

// @desc    Verifikasi OTP lalu kembalikan daftar pesanan (tanpa login)
// @route   POST /api/pesanan/cek/verifikasi
// @access  Publik (dibatasi rate limiter)
const verifikasiOtpCekPembelian = async (req, res) => {
  try {
    const body = req.body || {};
    const kontak = bacaKontakCek(body);
    if (kontak.error) {
      return res.status(400).json({ success: false, message: kontak.error });
    }

    const otp = typeof body.otp === 'string' || typeof body.otp === 'number' ? String(body.otp).trim() : '';
    if (!new RegExp(`^\\d{${OTP_LENGTH}}$`).test(otp)) {
      return res.status(400).json({ success: false, message: `Masukkan ${OTP_LENGTH} digit kode OTP.` });
    }

    const record = await CekPesananOtp.findOne({
      where: { kontak: kunciKontak(kontak), is_used: false },
      order: [['created_at', 'DESC']],
    });

    if (!record) {
      return res
        .status(400)
        .json({ success: false, message: 'Kode OTP tidak valid atau sudah kedaluwarsa.' });
    }
    if (new Date() > record.expires_at) {
      return res.status(400).json({ success: false, message: 'Kode OTP sudah kedaluwarsa. Minta kode baru.' });
    }
    if (record.attempts >= MAX_ATTEMPTS) {
      return res
        .status(429)
        .json({ success: false, message: 'Terlalu banyak percobaan. Minta kode OTP baru.' });
    }

    if (!(await compareOtp(otp, record.otp_hash))) {
      await record.increment('attempts');
      return res.status(400).json({ success: false, message: 'Kode OTP tidak valid.' });
    }

    // OTP hanya berlaku sekali. Update bersyarat supaya dua request bersamaan tidak sama-sama lolos.
    const [terpakai] = await CekPesananOtp.update(
      { is_used: true },
      { where: { id: record.id, is_used: false } }
    );
    if (!terpakai) {
      return res
        .status(400)
        .json({ success: false, message: 'Kode OTP tidak valid atau sudah kedaluwarsa.' });
    }

    const pesananList = await cariPesananByKontak(kontak);

    // Tiket + QR diambil dari tabel `tiket` dan hanya untuk pesanan lunas
    const data = await Promise.all(
      pesananList.map(async (pesanan) =>
        formatHasilPembelian(
          pesanan,
          pesanan.status_bayar === 'lunas' ? await daftarTiket(pesanan.id, { sertakanKode: false }) : []
        )
      )
    );

    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('verifikasiOtpCekPembelian error:', error.message);
    return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.' });
  }
};

module.exports = {
  buatPesanan,
  uploadBuktiBayar,
  verifikasiPembayaran,
  refundPesanan,
  selesaikanRefund,
  getRiwayatPesanan,
  getDetailPesanan,
  getAllPesanan,
  kirimOtpCekPembelian,
  verifikasiOtpCekPembelian,
  midtransNotification,
};
