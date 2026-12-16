// services/pesananKadaluarsaService.js
// Menutup otomatis pesanan online yang tidak dibayar sampai batas waktu.
// Tidak bergantung pada webhook Midtrans, jadi tetap jalan di localhost.
const { Op } = require('sequelize');
const { Pesanan } = require('../models');
const { tutupTanpaBayar, terapkanStatusGateway } = require('./pembayaranService');
const { getTransactionStatus, cancelTransaction, isConfigured } = require('./midtransService');

// Masa berlaku pembayaran online (menit). Ubah lewat .env: ONLINE_PAYMENT_EXPIRY_MINUTES=15
const ONLINE_EXPIRY_MENIT = Number(process.env.ONLINE_PAYMENT_EXPIRY_MINUTES) || 30;
const GRACE_MENIT = 1; // toleransi selisih jam dengan payment gateway
const HARD_LIMIT_MENIT = 5; // lewat batas ini + payment gateway masih "pending" → paksa batal
const INTERVAL_MS = 60 * 1000;

let berjalan = false;

const prosesSatu = async (pesanan) => {
  const umurMenit = (Date.now() - new Date(pesanan.createdAt).getTime()) / 60000;

  // Jika tidak ada gateway_order_id = transfer manual, langsung tutup tanpa cek Midtrans
  if (!pesanan.gateway_order_id) {
    await tutupTanpaBayar(pesanan.id, 'kadaluarsa');
    return 'kadaluarsa';
  }

  // Jika Midtrans dikonfigurasi, cek status pembayaran
  if (isConfigured()) {
    try {
      const status = await getTransactionStatus(pesanan.gateway_order_id);

      if (status) {
        const hasil = await terapkanStatusGateway(
          pesanan.id,
          status.transaction_status,
          status.fraud_status
        );
        // lunas / kadaluarsa / ditolak sudah ditangani di atas.
        if (hasil.hasil !== 'tetap') return hasil.hasil;
        // Masih pending di Midtrans: beri waktu sebentar, lalu paksa batal.
        if (umurMenit < ONLINE_EXPIRY_MENIT + HARD_LIMIT_MENIT) return 'tunggu';
        await cancelTransaction(pesanan.gateway_order_id);
      }
      // status null = pembeli belum memilih metode bayar di Midtrans → aman ditutup.
    } catch (error) {
      // Jika error 403 (Access Denied) = kredensial salah, skip cek Midtrans
      if (error.status === 403 || (error.message && error.message.includes('Access denied'))) {
        console.warn(`⚠️ Midtrans 403 untuk pesanan #${pesanan.id}, skip cek status (kredensial mungkin salah)`);
        // Langsung tutup pesanan tanpa cek Midtrans lagi
        if (umurMenit >= ONLINE_EXPIRY_MENIT + GRACE_MENIT) {
          await tutupTanpaBayar(pesanan.id, 'kadaluarsa');
          return 'kadaluarsa';
        }
        return 'tunggu';
      }
      // Error lain (network, timeout) → lempar agar dicoba lagi nanti
      throw error;
    }
  }

  await tutupTanpaBayar(pesanan.id, 'kadaluarsa');
  return 'kadaluarsa';
};

const sapuPesananKadaluarsa = async () => {
  if (berjalan) return; // cegah tumpang tindih kalau putaran sebelumnya belum selesai
  berjalan = true;
  try {
    const batas = new Date(Date.now() - (ONLINE_EXPIRY_MENIT + GRACE_MENIT) * 60000);
    const kandidat = await Pesanan.findAll({
      where: {
        status_bayar: 'pending',
        order_type: 'online',
        bukti_bayar: null,
        createdAt: { [Op.lt]: batas },
      },
      limit: 50,
      order: [['id', 'ASC']],
    });

    let ditutup = 0;
    for (const pesanan of kandidat) {
      try {
        const hasil = await prosesSatu(pesanan);
        if (hasil === 'kadaluarsa') ditutup += 1;
      } catch (error) {
        // Pesanan sudah diproses pihak lain (webhook/admin) atau Midtrans sedang error: lewati.
        if (error.status !== 400) {
          console.warn(`Sweeper: pesanan #${pesanan.id} dilewati:`, error.message);
        }
      }
    }
    if (ditutup > 0) console.log(`🕒 ${ditutup} pesanan online kedaluwarsa ditutup, kuota dikembalikan.`);
  } catch (error) {
    console.error('Sweeper pesanan kedaluwarsa gagal:', error.message);
  } finally {
    berjalan = false;
  }
};

const mulaiSweeperPesanan = () => {
  sapuPesananKadaluarsa(); // langsung sapu sekali saat server nyala
  const timer = setInterval(sapuPesananKadaluarsa, INTERVAL_MS);
  timer.unref?.();
  return timer;
};

module.exports = { ONLINE_EXPIRY_MENIT, sapuPesananKadaluarsa, mulaiSweeperPesanan };