// Alur refund: pesanan online lunas (admin), penolakan/gangguan gateway, tandai selesai, notifikasi Midtrans, void offline.
// Midtrans di-mock (tests/helpers/setup.js); pemanggilan refund sungguhan ke Midtrans TIDAK diuji di sini.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mulai } = require('./helpers/setup');
const { buatPesananOnline, kirimWebhook, bayarOnline } = require('./helpers/online');

let ctx, admin, petugas, pelanggan, ev, kat;
const stok = async () => (await ctx.models.KategoriTiket.findByPk(kat.id)).terjual;
const refundOk = (b) => ({ http: 200, body: { status_code: '200', status_message: 'Success, refund request is approved', refund_key: b.refund_key, transaction_status: 'refund' } });
const refundTolak = () => ({ http: 200, body: { status_code: '412', status_message: 'Merchant cannot modify the status of the transaction' } });
const refund5xx = () => ({ http: 500, body: { status_code: '500', status_message: 'Internal error' } });
const lunasOnline = async (jumlah = 2) => bayarOnline(ctx, await buatPesananOnline(ctx, pelanggan, ev, kat, jumlah));
const auditAksi = (id, aksi) => ctx.models.AuditLog.findAll({ where: { entitas: 'pesanan', entitas_id: id, ...(aksi ? { aksi } : {}) }, order: [['id', 'ASC']] });

test.before(async () => {
  ctx = await mulai('refund');
  admin = await ctx.f.user('admin', 'Admin Refund');
  petugas = await ctx.f.user('admin_offline', 'Petugas Refund');
  pelanggan = await ctx.f.user('pelanggan', 'Pelanggan Refund');
  ev = await ctx.f.event();
  kat = await ctx.f.kategori(ev, { harga: 100000, kuota: 200 });
});
test.after(async () => { await ctx.selesai(); });
test.beforeEach(() => { ctx.mock.refund = null; ctx.mock.refundBody.length = 0; });

test('refund online lunas berhasil: pesanan batal, kuota kembali, tiket dibatalkan, Midtrans dipanggil dengan kunci & nominal benar, audit lengkap', async () => {
  const p = await lunasOnline(2);
  const sebelum = await stok();
  assert.equal(await ctx.models.Tiket.count({ where: { pesanan_id: p.id, status: 'aktif' } }), 2);
  ctx.mock.refund = refundOk;

  const r = await ctx.api(admin).post(`/pesanan/${p.id}/refund`, { alasan: 'Acara dibatalkan penyelenggara' });
  assert.equal(r.status, 200, r.teks);
  assert.equal(r.body.data.refund_status, 'berhasil');
  assert.equal(r.body.data.status_bayar, 'ditolak');
  assert.equal(r.body.data.pembatal.nama, 'Admin Refund');

  const row = await p.reload();
  assert.equal(row.dibatalkan_oleh, admin.id);
  assert.equal(row.alasan_batal, 'Acara dibatalkan penyelenggara');
  assert.equal(Number(row.refund_jumlah), 200000);
  assert.ok(row.refund_pada);
  assert.equal(row.refund_ref, `RF-${p.id}`);
  assert.equal(await stok(), sebelum - 2);
  assert.equal(await ctx.models.Tiket.count({ where: { pesanan_id: p.id, status: 'dibatalkan' } }), 2);
  assert.deepEqual(ctx.mock.refundBody.map((b) => [b.refund_key, b.amount]), [[`RF-${p.id}`, 200000]]);

  const log = await auditAksi(p.id);
  assert.deepEqual(log.map((x) => x.aksi), ['pesanan.refund', 'pesanan.refund_gateway']);
  assert.equal(log[0].user_id, admin.id);
  assert.match(log[0].ringkasan, /Acara dibatalkan penyelenggara/);

  // tidak bisa dua kali dan stok tidak berkurang dua kali
  assert.equal((await ctx.api(admin).post(`/pesanan/${p.id}/refund`, { alasan: 'sekali lagi' })).status, 409);
  assert.equal(await stok(), sebelum - 2);
  assert.equal(ctx.mock.refundBody.length, 1);
});

test('validasi & hak akses refund', async () => {
  const p = await lunasOnline(1);
  ctx.mock.refund = refundOk;
  assert.equal((await ctx.api(null).post(`/pesanan/${p.id}/refund`, { alasan: 'xxx' })).status, 401);
  assert.equal((await ctx.api(pelanggan).post(`/pesanan/${p.id}/refund`, { alasan: 'xxx' })).status, 403);
  assert.equal((await ctx.api(petugas).post(`/pesanan/${p.id}/refund`, { alasan: 'xxx' })).status, 403);
  assert.equal((await ctx.api(admin).post(`/pesanan/${p.id}/refund`, {})).status, 400); // alasan wajib
  assert.equal((await ctx.api(admin).post(`/pesanan/${p.id}/refund`, { alasan: 'ab' })).status, 400);
  assert.equal((await ctx.api(admin).post('/pesanan/999999/refund', { alasan: 'xxx' })).status, 404);
  assert.equal((await ctx.api(admin).post('/pesanan/abc/refund', { alasan: 'xxx' })).status, 404);
  assert.equal((await p.reload()).status_bayar, 'lunas'); // semua penolakan tidak mengubah apa pun
  assert.equal(ctx.mock.refundBody.length, 0);

  const pending = await buatPesananOnline(ctx, pelanggan, ev, kat, 1);
  const r = await ctx.api(admin).post(`/pesanan/${pending.id}/refund`, { alasan: 'belum bayar' });
  assert.equal(r.status, 409);
  assert.match(r.body.message, /belum dibayar/);

  // pesanan offline dibatalkan lewat menu loket
  const off = await ctx.klien(petugas).post('/pesanan', { event_id: ev.id, kategori_tiket_id: kat.id, jumlah: 1, nama_pembeli: 'Budi', metode_bayar: 'tunai' });
  const rOff = await ctx.api(admin).post(`/pesanan/${off.body.data.id}/refund`, { alasan: 'offline lewat sini' });
  assert.equal(rOff.status, 400);
});

test('tiket sudah dipindai: refund ditolak 409 dan tidak ada yang berubah', async () => {
  const p = await lunasOnline(2);
  await ctx.models.Tiket.update({ status: 'terpakai' }, { where: { pesanan_id: p.id, nomor_urut: 1 } });
  const sebelum = await stok();
  ctx.mock.refund = refundOk;
  const r = await ctx.api(admin).post(`/pesanan/${p.id}/refund`, { alasan: 'sudah masuk tapi minta refund' });
  assert.equal(r.status, 409);
  const row = await p.reload();
  assert.equal(row.status_bayar, 'lunas');
  assert.equal(row.refund_status, null);
  assert.equal(await stok(), sebelum);
  assert.equal(ctx.mock.refundBody.length, 0);
  assert.equal((await auditAksi(p.id, 'pesanan.refund')).length, 0);
});

test('Midtrans menolak refund (metode tidak mendukung) → status manual; tandai selesai butuh referensi; tidak bisa dua kali', async () => {
  const p = await lunasOnline(1);
  ctx.mock.refund = refundTolak;
  const r = await ctx.api(admin).post(`/pesanan/${p.id}/refund`, { alasan: 'pembeli minta' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.refund_status, 'manual');
  assert.match(r.body.data.refund_catatan, /Payment gateway menolak refund otomatis/);
  assert.equal(r.body.data.status_bayar, 'ditolak'); // pesanan tetap dibatalkan, kuota kembali

  assert.equal((await ctx.api(admin).post(`/pesanan/${p.id}/refund/selesai`, {})).status, 400);
  assert.equal((await ctx.api(petugas).post(`/pesanan/${p.id}/refund/selesai`, { referensi: 'TRF-123' })).status, 403);
  const sel = await ctx.api(admin).post(`/pesanan/${p.id}/refund/selesai`, { referensi: 'TRF-BCA-8891', catatan: 'transfer ke rekening pembeli' });
  assert.equal(sel.status, 200, sel.teks);
  assert.equal(sel.body.data.refund_status, 'berhasil');
  assert.equal(sel.body.data.refund_ref, 'TRF-BCA-8891');
  assert.equal(sel.body.data.pengembali.nama, 'Admin Refund');
  assert.equal((await ctx.api(admin).post(`/pesanan/${p.id}/refund/selesai`, { referensi: 'TRF-BCA-8891' })).status, 409);
  assert.deepEqual((await auditAksi(p.id)).map((x) => x.aksi), ['pesanan.refund', 'pesanan.refund_gateway', 'pesanan.refund_selesai']);

  // pesanan yang tidak pernah di-refund
  const lain = await lunasOnline(1);
  assert.equal((await ctx.api(admin).post(`/pesanan/${lain.id}/refund/selesai`, { referensi: 'TRF-000' })).status, 409);
});

test('gateway bermasalah (5xx) → tetap "menunggu"; coba lagi memakai kunci refund yang sama, kuota tidak dikembalikan dua kali', async () => {
  const p = await lunasOnline(2);
  const sebelum = await stok();
  ctx.mock.refund = refund5xx;
  const r1 = await ctx.api(admin).post(`/pesanan/${p.id}/refund`, { alasan: 'minta refund' });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.data.refund_status, 'menunggu');
  assert.equal(await stok(), sebelum - 2);

  ctx.mock.refund = refundOk;
  const r2 = await ctx.api(admin).post(`/pesanan/${p.id}/refund`, {}); // tanpa alasan: ini percobaan ulang
  assert.equal(r2.status, 200, r2.teks);
  assert.equal(r2.body.data.refund_status, 'berhasil');
  assert.equal(await stok(), sebelum - 2);
  assert.deepEqual(ctx.mock.refundBody.map((b) => b.refund_key), [`RF-${p.id}`, `RF-${p.id}`]);
  assert.equal((await auditAksi(p.id, 'pesanan.refund')).length, 1);
  assert.equal((await auditAksi(p.id, 'pesanan.refund_ulang')).length, 1);
});

test('refund yang sudah dilakukan di dashboard Midtrans terdeteksi saat dicoba: tidak memanggil refund lagi', async () => {
  const p = await lunasOnline(1);
  ctx.mock.refund = refund5xx;
  await ctx.api(admin).post(`/pesanan/${p.id}/refund`, { alasan: 'minta refund' });
  assert.equal((await p.reload()).refund_status, 'menunggu');
  ctx.mock.status[p.gateway_order_id] = { transaction_status: 'refund', gross_amount: Number(p.total_harga).toFixed(2), order_id: p.gateway_order_id };
  ctx.mock.refundBody.length = 0;
  const r = await ctx.api(admin).post(`/pesanan/${p.id}/refund`, {});
  assert.equal(r.body.data.refund_status, 'berhasil');
  assert.equal(ctx.mock.refundBody.length, 0);
});

test('pembayaran tidak tercatat di Midtrans (disetujui manual) → refund dialihkan ke manual, tanpa memanggil refund', async () => {
  const p = await buatPesananOnline(ctx, pelanggan, ev, kat, 1);
  const v = await ctx.api(admin).patch(`/pesanan/${p.id}/verifikasi`, { aksi: 'setujui', catatan: 'bukti transfer di WhatsApp' });
  assert.equal(v.status, 200, v.teks);
  ctx.mock.refund = refundOk;
  const r = await ctx.api(admin).post(`/pesanan/${p.id}/refund`, { alasan: 'pembeli minta' });
  assert.equal(r.body.data.refund_status, 'manual');
  assert.match(r.body.data.refund_catatan, /tidak mencatat pembayaran/);
  assert.equal(ctx.mock.refundBody.length, 0);
});

test('pesanan pembayaran manual lama (tanpa order Midtrans) → refund manual dengan petunjuk transfer', async () => {
  const p = await lunasOnline(1);
  await ctx.db.query('UPDATE pesanan SET gateway_order_id = NULL WHERE id = $1', [p.id]);
  ctx.mock.refund = refundOk;
  const r = await ctx.api(admin).post(`/pesanan/${p.id}/refund`, { alasan: 'pembeli minta' });
  assert.equal(r.body.data.refund_status, 'manual');
  assert.match(r.body.data.refund_catatan, /transfer/i);
  assert.equal(ctx.mock.refundBody.length, 0);
});

test('webhook refund penuh dari dashboard Midtrans pada pesanan lunas → pesanan dibatalkan otomatis, kuota kembali, dicatat sebagai Sistem; diulang tidak menggandakan', async () => {
  const p = await lunasOnline(3);
  const sebelum = await stok();
  const w = await kirimWebhook(ctx, p, 'refund', { refund_chargeback_id: 77 });
  assert.equal(w.status, 200, w.teks);
  const row = await p.reload();
  assert.equal(row.status_bayar, 'ditolak');
  assert.equal(row.refund_status, 'berhasil');
  assert.equal(row.dibatalkan_oleh, null);
  assert.equal(row.payment_status, 'refund');
  assert.equal(await stok(), sebelum - 3);
  assert.equal(await ctx.models.Tiket.count({ where: { pesanan_id: p.id, status: 'dibatalkan' } }), 3);
  const log = await auditAksi(p.id, 'pesanan.refund_dashboard');
  assert.equal(log.length, 1);
  assert.equal(log[0].user_nama, 'Sistem');
  assert.equal(log[0].user_id, null);

  assert.equal((await kirimWebhook(ctx, p, 'refund')).status, 200);
  assert.equal(await stok(), sebelum - 3);
  assert.equal((await auditAksi(p.id, 'pesanan.refund_dashboard')).length, 1);
});

test('webhook refund: tiket sudah dipindai → pesanan tidak dibatalkan, tetapi konflik dicatat untuk admin', async () => {
  const p = await lunasOnline(1);
  await ctx.models.Tiket.update({ status: 'terpakai' }, { where: { pesanan_id: p.id } });
  assert.equal((await kirimWebhook(ctx, p, 'refund')).status, 200);
  assert.equal((await p.reload()).status_bayar, 'lunas');
  const log = await auditAksi(p.id, 'pesanan.refund_konflik');
  assert.equal(log.length, 1);
  assert.match(log[0].ringkasan, /PERLU DICEK/);
});

test('webhook refund konfirmasi untuk refund yang kita minta ("menunggu") → berhasil; partial_refund tidak membatalkan apa pun', async () => {
  const p = await lunasOnline(1);
  ctx.mock.refund = refund5xx;
  await ctx.api(admin).post(`/pesanan/${p.id}/refund`, { alasan: 'minta refund' });
  assert.equal((await p.reload()).refund_status, 'menunggu');
  assert.equal((await kirimWebhook(ctx, p, 'refund')).status, 200);
  assert.equal((await p.reload()).refund_status, 'berhasil');

  const q = await lunasOnline(1);
  const sebelum = await stok();
  assert.equal((await kirimWebhook(ctx, q, 'partial_refund', { refund_amount: '10000.00' })).status, 200);
  assert.equal((await q.reload()).status_bayar, 'lunas');
  assert.equal(await stok(), sebelum);
  assert.equal((await auditAksi(q.id, 'pesanan.refund_sebagian')).length, 1);
});

test('webhook dengan tanda tangan salah ditolak (tidak membatalkan apa pun)', async () => {
  const p = await lunasOnline(1);
  const body = { order_id: p.gateway_order_id, status_code: '200', gross_amount: Number(p.total_harga).toFixed(2), transaction_status: 'refund', signature_key: 'ngawur' };
  assert.equal((await ctx.api(null).post('/pesanan/webhook/midtrans', body)).status, 401);
  assert.equal((await p.reload()).status_bayar, 'lunas');
});

test('void offline Midtrans lunas oleh admin: refund otomatis ke Midtrans; void tunai oleh petugas: refund_status tunai', async () => {
  const pt = ctx.klien(petugas), adm = ctx.klien(admin);
  const jual = (metode) => pt.post('/pesanan', { event_id: ev.id, kategori_tiket_id: kat.id, jumlah: 1, nama_pembeli: 'Budi', metode_bayar: metode });

  const m = (await jual('midtrans')).body.data.id;
  const rm = await ctx.models.Pesanan.findByPk(m);
  ctx.mock.status[rm.gateway_order_id] = { transaction_status: 'settlement', fraud_status: 'accept', gross_amount: Number(rm.total_harga).toFixed(2), order_id: rm.gateway_order_id };
  await pt.get(`/pesanan/${m}/status`);
  ctx.mock.refund = refundOk;
  const ok = await adm.post(`/pesanan/${m}/batal`, { alasan: 'pembeli berubah pikiran' });
  assert.equal(ok.status, 200, ok.teks);
  assert.equal(ok.body.data.refund_status, 'berhasil');
  assert.equal(ok.body.data.perlu_refund_manual, false);
  assert.match(ok.body.message, /dikembalikan lewat Midtrans/);
  assert.equal(ctx.mock.refundBody[0].refund_key, `RF-${m}`);
  assert.equal((await auditAksi(m, 'pesanan.batal_offline')).length, 1);

  const t = (await jual('tunai')).body.data.id;
  const bt = await pt.post(`/pesanan/${t}/batal`, { alasan: 'salah input' });
  assert.equal(bt.status, 200);
  const rt = await ctx.models.Pesanan.findByPk(t);
  assert.equal(rt.refund_status, 'tunai');
  assert.equal(Number(rt.refund_jumlah), 100000);
  assert.equal(rt.refund_oleh, petugas.id);

  // void yang belum dibayar: tidak ada uang → tidak ada status refund
  const n = (await jual('midtrans')).body.data.id;
  assert.equal((await pt.post(`/pesanan/${n}/batal`, { alasan: 'tidak jadi bayar' })).status, 200);
  assert.equal((await ctx.models.Pesanan.findByPk(n)).refund_status, null);
});

test('pelanggan melihat pesanannya dibatalkan + status refund, tetapi TIDAK catatan internal admin', async () => {
  const p = await lunasOnline(1);
  ctx.mock.refund = refundTolak; // menghasilkan refund_catatan berisi galat gateway (internal)
  await ctx.api(admin).patch(`/pesanan/${p.id}/verifikasi`, { aksi: 'tolak' }).catch(() => null); // sudah lunas: ditolak 400, tidak mengubah apa pun
  const r = await ctx.api(admin).post(`/pesanan/${p.id}/refund`, { alasan: 'alasan internal admin' });
  assert.equal(r.body.data.refund_status, 'manual');
  assert.ok(r.body.data.refund_catatan);

  const detail = await ctx.api(pelanggan).get(`/pesanan/${p.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.status_bayar, 'ditolak');
  assert.ok(detail.body.data.dibatalkan_pada);
  assert.equal(detail.body.data.refund_status, 'manual');
  const riwayat = (await ctx.api(pelanggan).get('/pesanan/riwayat')).body.data.find((x) => x.id === p.id);
  for (const respons of [detail.body.data, riwayat]) {
    for (const kolom of ['refund_catatan', 'refund_ref', 'refund_oleh', 'alasan_batal', 'dibatalkan_oleh', 'catatan_verifikasi', 'diverifikasi_oleh']) {
      assert.equal(respons[kolom], undefined, `${kolom} bocor ke pelanggan`);
    }
  }
  // admin tetap melihatnya
  const admin1 = (await ctx.api(admin).get('/pesanan')).body.data.find((x) => x.id === p.id);
  assert.equal(admin1.alasan_batal, 'alasan internal admin');
  assert.ok(admin1.refund_catatan);
});

test('antrean refund tertunda tampil di dashboard dan daftar pesanan admin memuat pelaku', async () => {
  const dash = await ctx.api(admin).get('/dashboard');
  const tertunda = Number((await ctx.db.query("SELECT COUNT(*)::int AS n FROM pesanan WHERE refund_status IN ('menunggu','manual')")).rows[0].n);
  assert.equal(dash.body.data.ringkasan.refund_tertunda, tertunda);

  const daftar = await ctx.api(admin).get('/pesanan');
  const batal = daftar.body.data.find((x) => x.refund_status === 'berhasil' && x.pembatal);
  assert.ok(batal);
  assert.equal(batal.pembatal.nama, 'Admin Refund');
});
