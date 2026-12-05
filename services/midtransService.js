const crypto = require('crypto');
const { BATAS_BAYAR_MENIT } = require('../utils/batasBayar');

const isConfigured = () =>
  Boolean(process.env.MIDTRANS_SERVER_KEY && process.env.FRONTEND_URL);

const getSnapUrl = () =>
  process.env.MIDTRANS_IS_PRODUCTION === 'true'
    ? 'https://app.midtrans.com/snap/v1/transactions'
    : 'https://app.sandbox.midtrans.com/snap/v1/transactions';

const getApiBase = () =>
  process.env.MIDTRANS_IS_PRODUCTION === 'true'
    ? 'https://api.midtrans.com'
    : 'https://api.sandbox.midtrans.com';

const authHeader = () =>
  `Basic ${Buffer.from(`${process.env.MIDTRANS_SERVER_KEY}:`).toString('base64')}`;

// Opsi tambahan (semuanya opsional, perilaku online tidak berubah):
//  - finishUrl: null = tanpa redirect selesai (dipakai loket offline, pembeli membayar di HP-nya sendiri)
//  - expiryMinutes: masa berlaku sesi pembayaran (default 30 menit)
const createSnapTransaction = async ({ pesanan, kategori, user, finishUrl, expiryMinutes = BATAS_BAYAR_MENIT }) => {
  if (!isConfigured()) {
    const error = new Error('Payment gateway belum dikonfigurasi.');
    error.status = 503;
    throw error;
  }

  const orderId = pesanan.gateway_order_id;
  const requestBody = {
    transaction_details: {
      order_id: orderId,
      gross_amount: Number(pesanan.total_harga),
    },
    item_details: [
      {
        id: String(kategori.id),
        price: Number(kategori.harga),
        quantity: pesanan.jumlah,
        name: `${kategori.nama_kelas} - ${pesanan.jumlah} tiket`.slice(0, 50),
      },
    ],
    customer_details: {
      first_name: user.nama,
      ...(user.email ? { email: user.email } : {}),
      ...(user.no_telepon ? { phone: user.no_telepon } : {}),
    },
    ...(finishUrl === null
      ? {}
      : {
          callbacks: {
            finish:
              finishUrl ||
              `${process.env.FRONTEND_URL.replace(/\/+$/, '')}/pembelian/sukses?order=${pesanan.id}`,
          },
        }),
    expiry: { unit: 'minute', duration: expiryMinutes },
  };

  const response = await fetch(getSnapUrl(), {
    method: 'POST',
    headers: {
      Authorization: authHeader(),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(15000),
  });

  const result = await response.json();
  if (!response.ok || typeof result.redirect_url !== 'string') {
    console.error('Midtrans Snap transaction creation failed:', response.status, result);
    const error = new Error('Sesi pembayaran gagal dibuat. Silakan coba lagi atau hubungi admin.');
    error.status = 502;
    throw error;
  }

  return { orderId, paymentUrl: result.redirect_url };
};

// Tanya status transaksi langsung ke Midtrans (dipakai saat webhook belum/tidak sampai, mis. di localhost).
// Mengembalikan null kalau Midtrans belum mengenal order itu (pembeli belum memilih metode bayar).
const getTransactionStatus = async (orderId) => {
  if (!isConfigured()) {
    const error = new Error('Payment gateway belum dikonfigurasi.');
    error.status = 503;
    throw error;
  }
  const response = await fetch(`${getApiBase()}/v2/${encodeURIComponent(orderId)}/status`, {
    method: 'GET',
    headers: { Authorization: authHeader(), Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  let result = null;
  try {
    result = await response.json();
  } catch {
    result = null;
  }
  // Midtrans kadang membalas HTTP 200 dengan status_code "404" di dalam body.
  if (response.status === 404 || (result && String(result.status_code) === '404')) return null;
  if (!response.ok || !result || typeof result.transaction_status !== 'string') {
    console.error('Midtrans status check failed:', response.status, result);
    const error = new Error('Status pembayaran gagal dicek. Coba lagi sebentar.');
    error.status = 502;
    throw error;
  }
  return result;
};

// Batalkan sesi pembayaran di Midtrans (best effort; kegagalan tidak menggagalkan pembatalan lokal).
const cancelTransaction = async (orderId) => {
  if (!isConfigured()) return false;
  try {
    const response = await fetch(`${getApiBase()}/v2/${encodeURIComponent(orderId)}/cancel`, {
      method: 'POST',
      headers: { Authorization: authHeader(), Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    return response.ok;
  } catch (error) {
    console.warn('Midtrans cancel failed:', error.message);
    return false;
  }
};

const verifyNotification = (notification) => {
  const serverKey = process.env.MIDTRANS_SERVER_KEY;
  if (!serverKey || !notification || typeof notification !== 'object') return false;

  const { order_id: orderId, status_code: statusCode, gross_amount: grossAmount, signature_key: signature } = notification;
  if (![orderId, statusCode, grossAmount, signature].every((value) => typeof value === 'string')) return false;

  const expected = crypto
    .createHash('sha512')
    .update(`${orderId}${statusCode}${grossAmount}${serverKey}`)
    .digest();
  let received;
  try {
    received = Buffer.from(signature, 'hex');
  } catch {
    return false;
  }
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
};

module.exports = { createSnapTransaction, getTransactionStatus, cancelTransaction, isConfigured, verifyNotification };
