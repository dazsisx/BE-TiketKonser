// services/shiftService.js
// Perhitungan kas shift kasir. Satu-satunya tempat rumus rekonsiliasi ditulis (dipakai saat tutup shift,
// saat menampilkan shift berjalan, dan saat melihat riwayat).
//
// Jendela shift = [dibuka_pada, ditutup_pada) untuk shift yang sudah ditutup, atau [dibuka_pada, sekarang) untuk
// yang masih terbuka. Hanya transaksi milik petugas itu (pesanan.dibuat_oleh) yang dihitung.
//
// TUNAI (direkonsiliasi):
//   penjualan tunai = total transaksi tunai yang DIBUAT dalam jendela dan pernah lunas
//                     (termasuk yang kemudian dibatalkan; pembatalannya dihitung terpisah di bawah)
//   pembatalan tunai = total transaksi tunai yang DIBATALKAN OLEH petugas ini dalam jendela
//                     (uang dikembalikan ke pembeli dari laci petugas saat itu, walau transaksinya dibuat di shift lain)
//   seharusnya (kas_tunai_sistem) = kas_awal + penjualan tunai - pembatalan tunai
// MIDTRANS (hanya ditampilkan, tidak direkonsiliasi): transaksi lunas yang dibuat dalam jendela.
const { sequelize, ShiftKasir } = require('../models');

const shiftWajib = () => String(process.env.OFFLINE_WAJIB_SHIFT || '').trim().toLowerCase() === 'true';

const shiftTerbukaUser = (userId, { transaction } = {}) =>
  ShiftKasir.findOne({ where: { user_id: userId, ditutup_pada: null }, transaction });

const num = (v) => Number(v || 0);
const bulat2 = (v) => Math.round(v * 100) / 100;

/**
 * Rincian kas untuk satu shift.
 * @param shift   baris ShiftKasir (butuh user_id, dibuka_pada, kas_awal)
 * @param akhir   batas atas eksklusif (Date) atau null untuk shift yang masih berjalan
 */
const hitungRincian = async (shift, akhir, { transaction } = {}) => {
  const replacements = {
    uid: shift.user_id,
    mulai: new Date(shift.dibuka_pada),
    akhir: akhir ? new Date(akhir) : null,
  };
  const batasBuat = akhir ? 'AND p.created_at < :akhir' : '';
  const batasBatal = akhir ? 'AND p.dibatalkan_pada < :akhir' : '';
  const lunasTakBatal = "p.status_bayar = 'lunas' AND p.dibatalkan_pada IS NULL";

  const [penjualan] = await sequelize.query(
    `SELECT COALESCE(p.metode_bayar, 'tunai') AS metode,
            COUNT(*) FILTER (WHERE ${lunasTakBatal})::int                              AS transaksi,
            COALESCE(SUM(p.jumlah)      FILTER (WHERE ${lunasTakBatal}), 0)            AS tiket,
            COALESCE(SUM(p.total_harga) FILTER (WHERE ${lunasTakBatal}), 0)            AS pendapatan,
            COALESCE(SUM(p.total_harga) FILTER (WHERE p.dibatalkan_pada IS NOT NULL), 0) AS nilai_batal_kemudian,
            COUNT(*) FILTER (WHERE p.status_bayar = 'pending')::int                    AS menunggu
       FROM pesanan p
      WHERE p.order_type = 'offline'
        AND p.dibuat_oleh = :uid
        AND p.created_at >= :mulai ${batasBuat}
      GROUP BY 1`,
    { replacements, transaction }
  );

  const [pembatalan] = await sequelize.query(
    `SELECT COUNT(*)::int AS transaksi, COALESCE(SUM(p.total_harga), 0) AS nilai
       FROM pesanan p
      WHERE p.order_type = 'offline'
        AND COALESCE(p.metode_bayar, 'tunai') = 'tunai'
        AND p.dibatalkan_oleh = :uid
        AND p.dibatalkan_pada >= :mulai ${batasBatal}`,
    { replacements, transaction }
  );

  const per = Object.fromEntries(penjualan.map((r) => [r.metode, r]));
  const t = per.tunai || {};
  const m = per.midtrans || {};
  const kasAwal = num(shift.kas_awal);
  // Penjualan tunai kotor = yang masih lunas + yang dibuat di jendela ini lalu dibatalkan (nilai_batal_kemudian)
  const penjualanTunai = num(t.pendapatan) + num(t.nilai_batal_kemudian);
  const nilaiPembatalan = num(pembatalan[0].nilai);

  return {
    tunai: {
      transaksi: num(t.transaksi),
      tiket: num(t.tiket),
      kas_awal: kasAwal,
      penjualan: bulat2(penjualanTunai),
      pembatalan: { transaksi: num(pembatalan[0].transaksi), nilai: bulat2(nilaiPembatalan) },
      seharusnya: bulat2(kasAwal + penjualanTunai - nilaiPembatalan),
    },
    midtrans: {
      transaksi: num(m.transaksi),
      tiket: num(m.tiket),
      pendapatan: bulat2(num(m.pendapatan)),
      menunggu: num(m.menunggu),
    },
  };
};

module.exports = { shiftWajib, shiftTerbukaUser, hitungRincian, bulat2 };
