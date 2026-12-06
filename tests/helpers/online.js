// Bantu tes: pesanan ONLINE (lewat API pelanggan) dan pembayarannya lewat webhook Midtrans bertanda tangan.
const crypto = require('crypto');

const SERVER_KEY = 'SB-Mid-server-test';

const buatPesananOnline = async (ctx, pelanggan, event, kategori, jumlah = 1) => {
  const r = await ctx.api(pelanggan).post('/pesanan', { event_id: event.id, kategori_tiket_id: kategori.id, jumlah });
  if (r.status !== 201) throw new Error(`buat pesanan online gagal: ${r.teks}`);
  return ctx.models.Pesanan.findByPk(r.body.data.id);
};

const kirimWebhook = (ctx, pesanan, status, extra = {}) => {
  const gross = Number(pesanan.total_harga).toFixed(2);
  const body = { order_id: pesanan.gateway_order_id, status_code: '200', gross_amount: gross, transaction_status: status, fraud_status: 'accept', ...extra };
  body.signature_key = crypto.createHash('sha512').update(`${body.order_id}${body.status_code}${gross}${SERVER_KEY}`).digest('hex');
  return ctx.api(null).post('/pesanan/webhook/midtrans', body);
};

// Pelanggan membayar: settlement lewat webhook (tiket terbit)
const bayarOnline = async (ctx, pesanan) => {
  const r = await kirimWebhook(ctx, pesanan, 'settlement');
  if (r.status !== 200) throw new Error(`webhook settlement gagal: ${r.teks}`);
  ctx.mock.status[pesanan.gateway_order_id] = {
    transaction_status: 'settlement', fraud_status: 'accept', gross_amount: Number(pesanan.total_harga).toFixed(2), order_id: pesanan.gateway_order_id,
  };
  return pesanan.reload();
};

module.exports = { buatPesananOnline, kirimWebhook, bayarOnline, SERVER_KEY };
