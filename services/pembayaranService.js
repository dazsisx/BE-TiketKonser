// services/pembayaranService.js
// Satu-satunya tempat status pembayaran pesanan berubah. Dipakai verifikasi admin
// sekarang, dan nanti oleh webhook payment gateway (Midtrans) setelah tanda
// tangan notifikasinya diverifikasi. Frontend tidak pernah memanggil ini.
const { sequelize, Pesanan, KategoriTiket } = require('../models');
const { terbitkanTiket } = require('./tiketService');
const { getTransactionStatus } = require('./midtransService');
const { sudahLewatBatas, kondisiLewatBatas } = require('../utils/batasBayar');

const httpError = (status, message) => {
  const err = new Error(message);
  err.status = status;
  return err;
};

const dalamTransaksi = (transaction, fn) =>
  transaction ? fn(transaction) : sequelize.transaction(fn);

// Tandai pesanan lunas dan terbitkan tiketnya, atomik dan idempoten.
// Baris pesanan dikunci (FOR UPDATE), sehingga dua pemanggil bersamaan
// (klik ganda admin, webhook terkirim ulang) diproses bergantian dan hanya satu
// yang mengubah status. Pemanggil kedua melihat `sudahLunas: true`.
const konfirmasiLunas = (pesananId, { transaction } = {}) =>
  dalamTransaksi(transaction, async (t) => {
    const pesanan = await Pesanan.findByPk(pesananId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!pesanan) throw httpError(404, 'Pesanan tidak ditemukan.');

    if (pesanan.status_bayar === 'lunas') {
      const tiket = await terbitkanTiket(pesanan, t); // melengkapi jika belum ada
      return { pesanan, tiket, sudahLunas: true };
    }
    if (pesanan.status_bayar !== 'pending') {
      throw httpError(400, 'Pesanan ini sudah diverifikasi sebelumnya.');
    }

    await pesanan.update({ status_bayar: 'lunas' }, { transaction: t });
    const tiket = await terbitkanTiket(pesanan, t);
    return { pesanan, tiket, sudahLunas: false };
  });

// Tutup pesanan yang belum dibayar ('ditolak' atau 'kadaluarsa') dan kembalikan kuota.
const tutupTanpaBayar = (pesananId, statusAkhir, { transaction } = {}) => {
  if (!['ditolak', 'kadaluarsa'].includes(statusAkhir)) {
    throw new Error('statusAkhir harus "ditolak" atau "kadaluarsa".');
  }

  return dalamTransaksi(transaction, async (t) => {
    const pesanan = await Pesanan.findByPk(pesananId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!pesanan) throw httpError(404, 'Pesanan tidak ditemukan.');
    if (pesanan.status_bayar !== 'pending') {
      throw httpError(400, 'Pesanan ini sudah diverifikasi sebelumnya.');
    }

    const kategori = await KategoriTiket.findByPk(pesanan.kategori_tiket_id, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (kategori) {
      await kategori.update(
        { terjual: Math.max(0, kategori.terjual - pesanan.jumlah) },
        { transaction: t }
      );
    }

    await pesanan.update({ status_bayar: statusAkhir }, { transaction: t });
    return { pesanan };
  });
};

// Terapkan status transaksi dari gateway (aturan sama dengan webhook Midtrans).
// Mengembalikan { hasil: 'lunas' | 'kadaluarsa' | 'ditolak' | 'tetap', barusanLunas }.
// `barusanLunas` true hanya pada pemanggil yang benar-benar mengubah pesanan menjadi lunas,
// jadi aman dipakai sebagai pemicu kirim e-tiket (webhook + polling tidak mengirim dua kali).
const terapkanStatusGateway = async (pesananId, transactionStatus, fraudStatus) => {
  const pesanan = await Pesanan.findByPk(pesananId);
  if (!pesanan) throw httpError(404, 'Pesanan tidak ditemukan.');
  if (pesanan.status_bayar !== 'pending') {
    return { hasil: pesanan.status_bayar === 'lunas' ? 'lunas' : 'tetap', barusanLunas: false };
  }

  const bayar =
    transactionStatus === 'settlement' ||
    (transactionStatus === 'capture' && fraudStatus === 'accept');

  if (bayar) {
    const { sudahLunas } = await konfirmasiLunas(pesananId);
    return { hasil: 'lunas', barusanLunas: !sudahLunas };
  }
  if (transactionStatus === 'expire') {
    await tutupTanpaBayar(pesananId, 'kadaluarsa').catch(() => {});
    return { hasil: 'kadaluarsa', barusanLunas: false };
  }
  if (transactionStatus === 'cancel' || transactionStatus === 'deny') {
    await tutupTanpaBayar(pesananId, 'ditolak').catch(() => {});
    return { hasil: 'ditolak', barusanLunas: false };
  }
  return { hasil: 'tetap', barusanLunas: false };
};

// Tutup pesanan online yang melewati batas bayar. Sebelum menutup, tanya Midtrans dulu supaya
// pembayaran yang masuk tepat sebelum batas (webhook terlambat) tidak ikut dikadaluarsakan.
// Mengembalikan true jika status pesanan berubah.
const kadaluarsakanJikaLewat = async (pesanan) => {
  if (!sudahLewatBatas(pesanan)) return false;
  try {
    const status = await getTransactionStatus(pesanan.gateway_order_id);
    if (status) {
      const hasil = await terapkanStatusGateway(pesanan.id, status.transaction_status, status.fraud_status);
      if (hasil.hasil !== 'tetap') return true;
    }
    // Midtrans tidak mengenal order ini atau masih "pending" padahal sesi sudah lewat: tutup.
    await tutupTanpaBayar(pesanan.id, 'kadaluarsa');
    return true;
  } catch (error) {
    // Midtrans tidak terjangkau / pesanan sudah diproses pihak lain: biarkan, dicoba lagi nanti.
    if (error.status !== 400) console.warn('kadaluarsakanJikaLewat:', pesanan.id, error.message);
    return false;
  }
};

// Sapu semua pesanan online yang sudah lewat batas bayar (dipanggil berkala dari app.js).
const kadaluarsakanSemuaLewat = async () => {
  const daftar = await Pesanan.findAll({ where: kondisiLewatBatas(), limit: 100 });
  let jumlah = 0;
  for (const pesanan of daftar) {
    if (await kadaluarsakanJikaLewat(pesanan)) jumlah += 1;
  }
  return jumlah;
};

module.exports = {
  konfirmasiLunas,
  tutupTanpaBayar,
  terapkanStatusGateway,
  kadaluarsakanJikaLewat,
  kadaluarsakanSemuaLewat,
};
