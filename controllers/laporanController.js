// Laporan penjualan offline: semua angka dihitung di PostgreSQL (bukan di browser).
//
// Aturan angka:
//   * Pendapatan = transaksi offline berstatus 'lunas' dan TIDAK dibatalkan (dibatalkan_pada kosong).
//     Transaksi void ('ditolak' + dibatalkan_pada), pending, dan kedaluwarsa tidak pernah masuk pendapatan.
//   * Waktu transaksi = pesanan.created_at, dipotong per hari menurut WIB (Asia/Jakarta). dari/sampai inklusif.
//   * "dibatalkan" = transaksi yang DIBUAT pada periode itu lalu dibatalkan (nilainya tidak masuk pendapatan).
//   * admin_offline hanya melihat transaksi miliknya pada event yang ditugaskan (utils/penugasan.js);
//     admin melihat semua dan boleh memfilter petugas_id.
const { sequelize } = require('../models');
const { predikatAkses } = require('../utils/penugasan');
const { parseRentang, kunciWIB } = require('../utils/rentangWib');

const MAKS_BARIS_CSV = 50000;
const LUNAS = "p.status_bayar = 'lunas' AND p.dibatalkan_pada IS NULL";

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

// Susun WHERE (alias tabel pesanan = p) + replacements dari query string dan role pemanggil.
const susunFilter = (req) => {
  const { dari, sampai, mulai, selesai } = parseRentang(req.query.dari, req.query.sampai);
  const kondisi = ["p.order_type = 'offline'"];
  const replacements = {};

  if (mulai) { kondisi.push('p.created_at >= :mulai'); replacements.mulai = mulai; }
  if (selesai) { kondisi.push('p.created_at < :selesai'); replacements.selesai = selesai; }

  for (const nama of ['event_id', 'petugas_id']) {
    const v = req.query[nama];
    if (v !== undefined && v !== '' && !isPositiveInt(v)) throw httpError(400, `${nama} harus berupa angka positif.`);
  }
  if (req.query.event_id) { kondisi.push('p.event_id = :event_id'); replacements.event_id = Number(req.query.event_id); }

  let petugasId = req.query.petugas_id ? Number(req.query.petugas_id) : null;
  if (req.user.role === 'admin_offline') {
    if (petugasId && petugasId !== Number(req.user.id)) {
      throw httpError(403, 'Anda hanya dapat melihat laporan milik sendiri.');
    }
    petugasId = Number(req.user.id);
    kondisi.push(predikatAkses('p.event_id', ':akses_user'));
    replacements.akses_user = req.user.id;
  }
  if (petugasId) { kondisi.push('p.dibuat_oleh = :petugas_id'); replacements.petugas_id = petugasId; }

  return {
    where: kondisi.join(' AND '),
    replacements,
    periode: { dari, sampai, zona: 'Asia/Jakarta' },
    filter: { event_id: req.query.event_id ? Number(req.query.event_id) : null, petugas_id: petugasId },
  };
};

const baris = (r, extra = {}) => ({
  ...extra,
  transaksi: num(r.transaksi),
  tiket: num(r.tiket),
  pendapatan: num(r.pendapatan),
});

// @route   GET /api/offline/laporan?dari=YYYY-MM-DD&sampai=YYYY-MM-DD&event_id=&petugas_id=
const getLaporanOffline = async (req, res) => {
  try {
    const { where, replacements, periode, filter } = susunFilter(req);

    // Satu snapshot (REPEATABLE READ): total dan semua rincian dijamin cocok walau ada transaksi masuk saat dihitung.
    const data = await sequelize.transaction(
      { isolationLevel: 'REPEATABLE READ' },
      async (t) => {
        const jalankan = async (sql) => (await sequelize.query(sql, { replacements, transaction: t }))[0];

        const perMetodeRows = await jalankan(
          `SELECT COALESCE(p.metode_bayar, 'tunai') AS metode,
                  COUNT(*)::int AS transaksi, COALESCE(SUM(p.jumlah), 0) AS tiket, COALESCE(SUM(p.total_harga), 0) AS pendapatan
             FROM pesanan p WHERE ${where} AND ${LUNAS} GROUP BY 1`
        );
        const perKategoriRows = await jalankan(
          `SELECT p.event_id, e.nama_event, p.kategori_tiket_id, k.nama_kelas,
                  COUNT(*)::int AS transaksi, COALESCE(SUM(p.jumlah), 0) AS tiket, COALESCE(SUM(p.total_harga), 0) AS pendapatan
             FROM pesanan p
             JOIN events e ON e.id = p.event_id
             JOIN kategori_tiket k ON k.id = p.kategori_tiket_id
            WHERE ${where} AND ${LUNAS}
            GROUP BY p.event_id, e.nama_event, p.kategori_tiket_id, k.nama_kelas
            ORDER BY SUM(p.total_harga) DESC, p.event_id, p.kategori_tiket_id`
        );
        const perPetugasRows = await jalankan(
          `SELECT p.dibuat_oleh AS petugas_id, u.nama AS nama,
                  COUNT(*)::int AS transaksi, COALESCE(SUM(p.jumlah), 0) AS tiket, COALESCE(SUM(p.total_harga), 0) AS pendapatan
             FROM pesanan p LEFT JOIN users u ON u.id = p.dibuat_oleh
            WHERE ${where} AND ${LUNAS}
            GROUP BY p.dibuat_oleh, u.nama
            ORDER BY SUM(p.total_harga) DESC, p.dibuat_oleh`
        );
        const perHariRows = await jalankan(
          `SELECT to_char(p.created_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD') AS tanggal,
                  COUNT(*)::int AS transaksi, COALESCE(SUM(p.jumlah), 0) AS tiket, COALESCE(SUM(p.total_harga), 0) AS pendapatan
             FROM pesanan p WHERE ${where} AND ${LUNAS}
            GROUP BY 1 ORDER BY 1 DESC`
        );
        const batalRows = await jalankan(
          `SELECT COUNT(*)::int AS transaksi, COALESCE(SUM(p.jumlah), 0) AS tiket, COALESCE(SUM(p.total_harga), 0) AS pendapatan
             FROM pesanan p WHERE ${where} AND p.dibatalkan_pada IS NOT NULL`
        );

        const perMetode = ['tunai', 'midtrans'].map((metode) => {
          const r = perMetodeRows.find((x) => x.metode === metode) || {};
          return baris(r, { metode });
        });
        const total = perMetode.reduce(
          (a, r) => ({ transaksi: a.transaksi + r.transaksi, tiket: a.tiket + r.tiket, pendapatan: a.pendapatan + r.pendapatan }),
          { transaksi: 0, tiket: 0, pendapatan: 0 }
        );

        const perKategori = perKategoriRows.map((r) =>
          baris(r, {
            event_id: Number(r.event_id),
            nama_event: r.nama_event,
            kategori_tiket_id: Number(r.kategori_tiket_id),
            nama_kelas: r.nama_kelas,
          })
        );
        const perEventMap = new Map();
        for (const r of perKategori) {
          const e = perEventMap.get(r.event_id) || { event_id: r.event_id, nama_event: r.nama_event, transaksi: 0, tiket: 0, pendapatan: 0 };
          e.transaksi += r.transaksi;
          e.tiket += r.tiket;
          e.pendapatan += r.pendapatan;
          perEventMap.set(r.event_id, e);
        }

        return {
          periode,
          filter,
          total,
          per_metode: perMetode,
          per_event: [...perEventMap.values()].sort((a, b) => b.pendapatan - a.pendapatan || a.event_id - b.event_id),
          per_kategori: perKategori,
          per_petugas: perPetugasRows.map((r) =>
            baris(r, { petugas_id: r.petugas_id === null ? null : Number(r.petugas_id), nama: r.nama ?? 'Tidak diketahui' })
          ),
          per_hari: perHariRows.map((r) => baris(r, { tanggal: r.tanggal })),
          dibatalkan: baris(batalRows[0]),
        };
      }
    );

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return handleError(res, error);
  }
};

// Awali sel yang bisa dibaca sebagai rumus oleh Excel dengan apostrof (angka murni dibiarkan).
const csvCell = (value) => {
  const text = value === null || value === undefined ? '' : String(value);
  const aman = /^[=+\-@\t\r]/.test(text) && Number.isNaN(Number(text)) ? `'${text}` : text;
  return `"${aman.replace(/"/g, '""')}"`;
};

const formatWaktu = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' });

// @route   GET /api/offline/laporan/csv?dari=&sampai=&event_id=&petugas_id=
// Satu baris per transaksi LUNAS (void/pending/kedaluwarsa tidak ikut), kolom sama dengan ekspor sebelumnya.
const unduhLaporanCsv = async (req, res) => {
  try {
    const { where, replacements } = susunFilter(req);

    const [[{ jumlah }]] = await sequelize.query(
      `SELECT COUNT(*)::int AS jumlah FROM pesanan p WHERE ${where} AND ${LUNAS}`,
      { replacements }
    );
    if (jumlah > MAKS_BARIS_CSV) {
      throw httpError(413, `Terlalu banyak transaksi (${jumlah}) untuk satu file. Persempit rentang tanggal (maks. ${MAKS_BARIS_CSV} baris).`);
    }

    const [rows] = await sequelize.query(
      `SELECT p.id, p.created_at, p.kode_tiket, p.nama_pembeli, p.no_telepon_pembeli, p.email_pembeli,
              e.nama_event, k.nama_kelas, p.jumlah, p.total_harga,
              COALESCE(p.metode_bayar, 'tunai') AS metode, p.status_bayar, u.nama AS petugas
         FROM pesanan p
         JOIN events e ON e.id = p.event_id
         JOIN kategori_tiket k ON k.id = p.kategori_tiket_id
         LEFT JOIN users u ON u.id = p.dibuat_oleh
        WHERE ${where} AND ${LUNAS}
        ORDER BY p.created_at DESC, p.id DESC`,
      { replacements }
    );

    const header = ['No', 'Waktu', 'Kode tiket', 'Pembeli', 'Telepon', 'Email', 'Acara', 'Kategori', 'Jumlah', 'Total', 'Metode bayar', 'Status', 'Petugas'];
    const lines = rows.map((r) =>
      [
        r.id, formatWaktu.format(new Date(r.created_at)), r.kode_tiket ?? '', r.nama_pembeli ?? '', r.no_telepon_pembeli ?? '',
        r.email_pembeli ?? '', r.nama_event, r.nama_kelas, r.jumlah, Number(r.total_harga),
        r.metode === 'midtrans' ? 'Non-tunai' : 'Tunai', r.status_bayar, r.petugas ?? '',
      ].map(csvCell).join(',')
    );

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="laporan-penjualan-offline-${kunciWIB(new Date())}.csv"`);
    return res.status(200).send('﻿' + [header.map(csvCell).join(','), ...lines].join('\r\n'));
  } catch (error) {
    return handleError(res, error);
  }
};

module.exports = { getLaporanOffline, unduhLaporanCsv };
