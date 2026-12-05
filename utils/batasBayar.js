// utils/batasBayar.js
// Batas waktu pembayaran pesanan online. Nilainya sama dengan masa berlaku sesi
// Midtrans yang dibuat saat pesanan dibuat (lihat createSnapTransaction), jadi
// batas ini tidak perlu kolom baru: dihitung dari waktu pesanan dibuat.
const { Op } = require('sequelize');

const BATAS_BAYAR_MENIT = Number(process.env.ONLINE_PAYMENT_EXPIRY_MINUTES) || 30;
// Toleransi sebelum pesanan benar-benar ditutup, memberi waktu webhook Midtrans yang terlambat.
const TOLERANSI_MENIT = 1;

const waktuDibuat = (pesanan) => pesanan.createdAt || pesanan.created_at || null;

// Hanya pesanan online yang menunggu pembayaran lewat Midtrans (belum unggah bukti manual) punya batas bayar.
const punyaBatasBayar = (pesanan) =>
  pesanan.status_bayar === 'pending' &&
  !pesanan.bukti_bayar &&
  Boolean(pesanan.payment_url) &&
  (pesanan.order_type || 'online') === 'online';

const hitungBatasBayar = (pesanan) => {
  const dibuat = waktuDibuat(pesanan);
  if (!dibuat || !punyaBatasBayar(pesanan)) return null;
  return new Date(new Date(dibuat).getTime() + BATAS_BAYAR_MENIT * 60000);
};

const sudahLewatBatas = (pesanan, sekarang = Date.now()) => {
  const batas = hitungBatasBayar(pesanan);
  return Boolean(batas) && sekarang > batas.getTime() + TOLERANSI_MENIT * 60000;
};

// Kondisi query untuk pesanan online pending yang sudah lewat batas.
const kondisiLewatBatas = (sekarang = Date.now()) => ({
  status_bayar: 'pending',
  order_type: 'online',
  bukti_bayar: null,
  payment_url: { [Op.ne]: null },
  createdAt: { [Op.lt]: new Date(sekarang - (BATAS_BAYAR_MENIT + TOLERANSI_MENIT) * 60000) },
});

module.exports = {
  BATAS_BAYAR_MENIT,
  hitungBatasBayar,
  sudahLewatBatas,
  kondisiLewatBatas,
};
