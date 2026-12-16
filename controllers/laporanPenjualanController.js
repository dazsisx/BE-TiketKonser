// Laporan penjualan SEMUA kanal (online + offline) untuk admin, dengan filter periode, acara, dan kanal, plus ekspor CSV.
// Semua angka dihitung di PostgreSQL. Hari dipotong menurut WIB (Asia/Jakarta); dari/sampai inklusif.
// (Laporan loket per petugas tetap di /api/offline/laporan.)
//
// Definisi:
//   * Penjualan/pendapatan = pesanan berstatus 'lunas' dan TIDAK dibatalkan, dihitung menurut waktu pesanan dibuat.
//   * "dibatalkan"         = pesanan yang DIBUAT pada periode lalu dibatalkan/di-refund (nilainya tidak masuk pendapatan).
//   * "refund"             = uang yang dikembalikan, dihitung menurut WAKTU PEMBATALAN (dibatalkan_pada) pada periode,
//                            dikelompokkan per status refund (tunai / menunggu / manual / berhasil).
//   * Metode bayar: offline = tunai | midtrans; online = midtrans (lewat gateway) atau transfer_manual (bukti transfer lama).
const { sequelize } = require('../models');
const { parseRentang, kunciWIB } = require('../utils/rentangWib');

const MAKS_BARIS_CSV = 50000;
const LUNAS = "p.status_bayar = 'lunas' AND p.dibatalkan_pada IS NULL";
const KANAL = "COALESCE(p.order_type, 'online')";
const METODE = `CASE WHEN ${KANAL} = 'offline' THEN COALESCE(p.metode_bayar, 'tunai')
                      WHEN p.gateway_order_id IS NOT NULL THEN 'midtrans'
                      ELSE 'transfer_manual' END`;
const CHANNELS = ['semua', 'online', 'offline'];

const httpError = (status, message) => {
  const err = new Error(message);
  err.status = status;
  return err;
};
const handleError = (res, error) => {
  if (error.status) return res.status(error.status).json({ success: false, message: error.message });
  console.error(error);
  return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.' });
};
const isPositiveInt = (v) => /^\d+$/.test(String(v)) && Number(v) > 0;
const num = (v) => Number(v || 0);

// kolomWaktu: kolom yang dipotong oleh dari/sampai (created_at untuk penjualan, dibatalkan_pada untuk refund)
const susunFilter = (req, kolomWaktu) => {
  const { dari, sampai, mulai, selesai } = parseRentang(req.query.dari, req.query.sampai);
  const kondisi = ['1 = 1'];
  const replacements = {};

  const channel = req.query.channel === undefined || req.query.channel === '' ? 'semua' : String(req.query.channel);
  if (!CHANNELS.includes(channel)) throw httpError(400, `channel harus salah satu dari: ${CHANNELS.join(', ')}.`);
  if (channel !== 'semua') { kondisi.push(`${KANAL} = :channel`); replacements.channel = channel; }

  const eventId = req.query.event_id;
  if (eventId !== undefined && eventId !== '' && !isPositiveInt(eventId)) throw httpError(400, 'event_id harus berupa angka positif.');
  if (eventId) { kondisi.push('p.event_id = :event_id'); replacements.event_id = Number(eventId); }

  if (mulai) { kondisi.push(`${kolomWaktu} >= :mulai`); replacements.mulai = mulai; }
  if (selesai) { kondisi.push(`${kolomWaktu} < :selesai`); replacements.selesai = selesai; }

  return {
    where: kondisi.join(' AND '),
    replacements,
    periode: { dari, sampai, zona: 'Asia/Jakarta' },
    filter: { channel, event_id: eventId ? Number(eventId) : null },
  };
};

const baris = (r, extra = {}) => ({ ...extra, transaksi: num(r.transaksi), tiket: num(r.tiket), pendapatan: num(r.pendapatan) });

// @route   GET /api/admin/laporan?dari=&sampai=&event_id=&channel=semua|online|offline
const getLaporanPenjualan = async (req, res) => {
  try {
    const jual = susunFilter(req, 'p.created_at');
    const batal = susunFilter(req, 'p.dibatalkan_pada');

    const data = await sequelize.transaction({ isolationLevel: 'REPEATABLE READ' }, async (t) => {
      const q = async (sql, replacements) => (await sequelize.query(sql, { replacements, transaction: t }))[0];
      const { where, replacements } = jual;
      const agregat = 'COUNT(*)::int AS transaksi, COALESCE(SUM(p.jumlah), 0) AS tiket, COALESCE(SUM(p.total_harga), 0) AS pendapatan';

      const perKanalRows = await q(`SELECT ${KANAL} AS kanal, ${agregat} FROM pesanan p WHERE ${where} AND ${LUNAS} GROUP BY 1`, replacements);
      const perMetodeRows = await q(`SELECT ${METODE} AS metode, ${agregat} FROM pesanan p WHERE ${where} AND ${LUNAS} GROUP BY 1`, replacements);
      const perKategoriRows = await q(
        `SELECT p.event_id, e.nama_event, p.kategori_tiket_id, k.nama_kelas, ${agregat}
           FROM pesanan p
           JOIN events e ON e.id = p.event_id
           JOIN kategori_tiket k ON k.id = p.kategori_tiket_id
          WHERE ${where} AND ${LUNAS}
          GROUP BY p.event_id, e.nama_event, p.kategori_tiket_id, k.nama_kelas
          ORDER BY SUM(p.total_harga) DESC, p.event_id, p.kategori_tiket_id`,
        replacements
      );
      const perHariRows = await q(
        `SELECT to_char(p.created_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD') AS tanggal, ${agregat},
                COALESCE(SUM(p.total_harga) FILTER (WHERE ${KANAL} = 'online'), 0)  AS pendapatan_online,
                COALESCE(SUM(p.total_harga) FILTER (WHERE ${KANAL} = 'offline'), 0) AS pendapatan_offline
           FROM pesanan p WHERE ${where} AND ${LUNAS} GROUP BY 1 ORDER BY 1 DESC`,
        replacements
      );
      const dibatalkanRows = await q(
        `SELECT ${agregat} FROM pesanan p WHERE ${where} AND p.dibatalkan_pada IS NOT NULL AND p.refund_status IS NOT NULL`,
        replacements
      );
      const refundRows = await q(
        `SELECT p.refund_status AS status, COUNT(*)::int AS transaksi, COALESCE(SUM(p.jumlah), 0) AS tiket,
                COALESCE(SUM(COALESCE(p.refund_jumlah, p.total_harga)), 0) AS pendapatan
           FROM pesanan p WHERE ${batal.where} AND p.dibatalkan_pada IS NOT NULL AND p.refund_status IS NOT NULL
          GROUP BY 1`,
        batal.replacements
      );

      const perKanal = ['online', 'offline'].map((kanal) => baris(perKanalRows.find((x) => x.kanal === kanal) || {}, { kanal }));
      const total = perKanal.reduce(
        (a, r) => ({ transaksi: a.transaksi + r.transaksi, tiket: a.tiket + r.tiket, pendapatan: a.pendapatan + r.pendapatan }),
        { transaksi: 0, tiket: 0, pendapatan: 0 }
      );
      const perMetode = ['tunai', 'midtrans', 'transfer_manual'].map((metode) => baris(perMetodeRows.find((x) => x.metode === metode) || {}, { metode }));

      const perKategori = perKategoriRows.map((r) =>
        baris(r, { event_id: Number(r.event_id), nama_event: r.nama_event, kategori_tiket_id: Number(r.kategori_tiket_id), nama_kelas: r.nama_kelas })
      );
      const perEventMap = new Map();
      for (const r of perKategori) {
        const e = perEventMap.get(r.event_id) || { event_id: r.event_id, nama_event: r.nama_event, transaksi: 0, tiket: 0, pendapatan: 0 };
        e.transaksi += r.transaksi; e.tiket += r.tiket; e.pendapatan += r.pendapatan;
        perEventMap.set(r.event_id, e);
      }

      const perStatus = ['tunai', 'menunggu', 'manual', 'berhasil'].map((status) => baris(refundRows.find((x) => x.status === status) || {}, { status }));
      const refundTotal = perStatus.reduce(
        (a, r) => ({ transaksi: a.transaksi + r.transaksi, tiket: a.tiket + r.tiket, pendapatan: a.pendapatan + r.pendapatan }),
        { transaksi: 0, tiket: 0, pendapatan: 0 }
      );

      return {
        periode: jual.periode,
        filter: jual.filter,
        total,
        per_kanal: perKanal,
        per_metode: perMetode,
        per_event: [...perEventMap.values()].sort((a, b) => b.pendapatan - a.pendapatan || a.event_id - b.event_id),
        per_kategori: perKategori,
        per_hari: perHariRows.map((r) =>
          baris(r, { tanggal: r.tanggal, pendapatan_online: num(r.pendapatan_online), pendapatan_offline: num(r.pendapatan_offline) })
        ),
        dibatalkan: baris(dibatalkanRows[0] || {}),
        refund: { ...refundTotal, per_status: perStatus, belum_selesai: perStatus.filter((s) => ['menunggu', 'manual'].includes(s.status)).reduce((a, s) => a + s.transaksi, 0) },
      };
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return handleError(res, error);
  }
};

// Sel yang bisa dibaca sebagai rumus oleh Excel diawali apostrof (angka murni dibiarkan).
const csvCell = (value) => {
  const text = value === null || value === undefined ? '' : String(value);
  const aman = /^[=+\-@\t\r]/.test(text) && Number.isNaN(Number(text)) ? `'${text}` : text;
  return `"${aman.replace(/"/g, '""')}"`;
};
const formatWaktu = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' });
const labelMetode = { tunai: 'Tunai', midtrans: 'Non-tunai', transfer_manual: 'Transfer manual' };

// @route   GET /api/admin/laporan/csv?jenis=penjualan|refund&dari=&sampai=&event_id=&channel=
// penjualan (default): satu baris per pesanan LUNAS tidak dibatalkan. refund: satu baris per pesanan yang dibatalkan/di-refund
// pada periode (menurut waktu pembatalan).
const unduhLaporanPenjualanCsv = async (req, res) => {
  try {
    const jenis = req.query.jenis === undefined || req.query.jenis === '' ? 'penjualan' : String(req.query.jenis);
    if (!['penjualan', 'refund'].includes(jenis)) throw httpError(400, 'jenis harus penjualan atau refund.');
    const refund = jenis === 'refund';

    const { where, replacements } = susunFilter(req, refund ? 'p.dibatalkan_pada' : 'p.created_at');
    const syarat = refund ? 'p.dibatalkan_pada IS NOT NULL AND p.refund_status IS NOT NULL' : LUNAS;

    const [[{ jumlah }]] = await sequelize.query(`SELECT COUNT(*)::int AS jumlah FROM pesanan p WHERE ${where} AND ${syarat}`, { replacements });
    if (jumlah > MAKS_BARIS_CSV) {
      throw httpError(413, `Terlalu banyak transaksi (${jumlah}) untuk satu file. Persempit rentang tanggal (maks. ${MAKS_BARIS_CSV} baris).`);
    }

    const [rows] = await sequelize.query(
      `SELECT p.id, p.created_at, p.kode_tiket, ${KANAL} AS kanal, COALESCE(u.nama, p.nama_pembeli) AS pembeli,
              COALESCE(u.no_telepon, p.no_telepon_pembeli) AS telepon, COALESCE(u.email, p.email_pembeli) AS email,
              e.nama_event, k.nama_kelas, p.jumlah, p.total_harga, ${METODE} AS metode, p.status_bayar,
              COALESCE(pt.nama, '') AS petugas, COALESCE(vf.nama, '') AS disetujui_oleh,
              p.dibatalkan_pada, p.alasan_batal, p.refund_status, p.refund_jumlah, p.refund_pada, p.refund_ref, COALESCE(pb.nama, '') AS dibatalkan_oleh_nama
         FROM pesanan p
         JOIN events e ON e.id = p.event_id
         JOIN kategori_tiket k ON k.id = p.kategori_tiket_id
         LEFT JOIN users u  ON u.id  = p.user_id
         LEFT JOIN users pt ON pt.id = p.dibuat_oleh
         LEFT JOIN users vf ON vf.id = p.diverifikasi_oleh
         LEFT JOIN users pb ON pb.id = p.dibatalkan_oleh
        WHERE ${where} AND ${syarat}
        ORDER BY ${refund ? 'p.dibatalkan_pada' : 'p.created_at'} DESC, p.id DESC`,
      { replacements }
    );

    const waktu = (v) => (v ? formatWaktu.format(new Date(v)) : '');
    const header = refund
      ? ['No', 'Waktu pesan', 'Waktu batal', 'Kanal', 'Kode tiket', 'Pembeli', 'Email', 'Acara', 'Kategori', 'Jumlah', 'Total', 'Metode bayar', 'Status refund', 'Nilai refund', 'Waktu refund selesai', 'Referensi', 'Dibatalkan oleh', 'Alasan']
      : ['No', 'Waktu', 'Kanal', 'Kode tiket', 'Pembeli', 'Telepon', 'Email', 'Acara', 'Kategori', 'Jumlah', 'Total', 'Metode bayar', 'Status', 'Petugas loket', 'Disetujui oleh'];
    const lines = rows.map((r) =>
      (refund
        ? [r.id, waktu(r.created_at), waktu(r.dibatalkan_pada), r.kanal, r.kode_tiket ?? '', r.pembeli ?? '', r.email ?? '', r.nama_event, r.nama_kelas, r.jumlah,
           Number(r.total_harga), labelMetode[r.metode], r.refund_status, Number(r.refund_jumlah ?? r.total_harga), waktu(r.refund_pada), r.refund_ref ?? '', r.dibatalkan_oleh_nama, r.alasan_batal ?? '']
        : [r.id, waktu(r.created_at), r.kanal, r.kode_tiket ?? '', r.pembeli ?? '', r.telepon ?? '', r.email ?? '', r.nama_event, r.nama_kelas, r.jumlah,
           Number(r.total_harga), labelMetode[r.metode], r.status_bayar, r.petugas, r.disetujui_oleh]
      ).map(csvCell).join(',')
    );

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="laporan-${jenis}-semua-kanal-${kunciWIB(new Date())}.csv"`);
    return res.status(200).send('\uFEFF' + [header.map(csvCell).join(','), ...lines].join('\r\n'));
  } catch (error) {
    return handleError(res, error);
  }
};

module.exports = { getLaporanPenjualan, unduhLaporanPenjualanCsv };
