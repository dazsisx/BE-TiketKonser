const withPembeli = (pesanan) => {
  const data = typeof pesanan.toJSON === 'function' ? pesanan.toJSON() : { ...pesanan };

  if (!data.user) {
    data.user = {
      id: null,
      nama: data.nama_pembeli,
      email: data.email_pembeli,
      no_telepon: data.no_telepon_pembeli,
    };
  }

  return data;
};

// Catatan internal admin yang tidak boleh sampai ke pembeli (alasan override, galat gateway, referensi transfer, siapa pelakunya).
// Status refund dan waktu pembatalan tetap dikirim supaya pembeli tahu pesanannya dibatalkan dan dananya diproses.
const KOLOM_INTERNAL = [
  'catatan_verifikasi', 'diverifikasi_oleh', 'diverifikasi_pada',
  'refund_catatan', 'refund_ref', 'refund_oleh', 'dibatalkan_oleh', 'alasan_batal',
];
const untukPelanggan = (data) => {
  for (const kolom of KOLOM_INTERNAL) delete data[kolom];
  return data;
};

module.exports = { withPembeli, untukPelanggan };