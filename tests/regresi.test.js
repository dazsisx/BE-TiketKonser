// Regresi fitur lama: void, Midtrans (snap, polling, webhook-free), idempotency, row lock stok, e-tiket (Resend di-mock).
const test = require('node:test');
const assert = require('node:assert/strict');
const { mulai } = require('./helpers/setup');

let ctx, admin, P, ev, kat;
const jual = (cl, jumlah, metode = 'tunai', extra = {}, headers) =>
  cl.post('/pesanan', { event_id: ev.id, kategori_tiket_id: kat.id, jumlah, nama_pembeli: 'Budi', metode_bayar: metode, ...extra }, headers);
const stok = async () => (await ctx.models.KategoriTiket.findByPk(kat.id)).terjual;
const tunggu = (ms) => new Promise((r) => setTimeout(r, ms));

test.before(async () => {
  ctx = await mulai('regresi');
  admin = await ctx.f.user('admin', 'Admin');
  P = await ctx.f.user('admin_offline', 'Petugas');
  ev = await ctx.f.event();
  kat = await ctx.f.kategori(ev, { harga: 100000, kuota: 40 });
});
test.after(async () => { await ctx.selesai(); });

test('void tunai: status ditolak + dibatalkan_*, stok kembali, tiket dibatalkan, keluar dari pendapatan, tak bisa dua kali', async () => {
  const p = ctx.klien(P);
  const before = await stok();
  const r = await jual(p, 3);
  assert.equal(r.status, 201);
  assert.equal(await stok(), before + 3);
  const id = r.body.data.id;
  assert.equal(await ctx.models.Tiket.count({ where: { pesanan_id: id, status: 'aktif' } }), 3);

  const batal = await p.post(`/pesanan/${id}/batal`, { alasan: 'Salah pilih kategori' });
  assert.equal(batal.status, 200);
  const row = await ctx.models.Pesanan.findByPk(id);
  assert.equal(row.status_bayar, 'ditolak');
  assert.ok(row.dibatalkan_pada);
  assert.equal(row.dibatalkan_oleh, P.id);
  assert.equal(row.alasan_batal, 'Salah pilih kategori');
  assert.equal(await stok(), before);
  assert.equal(await ctx.models.Tiket.count({ where: { pesanan_id: id, status: 'dibatalkan' } }), 3);
  assert.equal((await p.post(`/pesanan/${id}/batal`, { alasan: 'sekali lagi' })).status, 409);
  assert.equal((await p.post(`/pesanan/${id}/batal`, {})).status >= 400, true); // alasan wajib

  // transaksi void tidak masuk pendapatan: laporan = jumlah transaksi lunas yang tidak dibatalkan di database
  const lap = (await p.get('/laporan')).body.data;
  const manual = (await ctx.db.query(
    "SELECT COALESCE(SUM(total_harga),0)::int AS n, COUNT(*)::int AS c FROM pesanan WHERE order_type='offline' AND status_bayar='lunas' AND dibatalkan_pada IS NULL"
  )).rows[0];
  assert.equal(lap.total.pendapatan, manual.n);
  assert.equal(lap.total.transaksi, manual.c);
  assert.ok(lap.dibatalkan.transaksi >= 1 && lap.dibatalkan.pendapatan >= 300000);
  const dash = (await p.get('/dashboard')).body.data;
  assert.equal(dash.ringkasan.total_transaksi_offline, manual.c);
});

test('void: tiket sudah dipindai → 409; lewat jendela 24 jam → petugas 403, admin boleh', async () => {
  const p = ctx.klien(P), adm = ctx.klien(admin);
  const a = (await jual(p, 1)).body.data.id;
  await ctx.models.Tiket.update({ status: 'terpakai' }, { where: { pesanan_id: a } });
  assert.equal((await p.post(`/pesanan/${a}/batal`, { alasan: 'sudah masuk' })).status, 409);

  const b = (await jual(p, 1)).body.data.id;
  await ctx.db.query("UPDATE pesanan SET created_at = NOW() - INTERVAL '25 hours' WHERE id = $1", [b]);
  const lama = await p.post(`/pesanan/${b}/batal`, { alasan: 'terlambat batal' });
  assert.equal(lama.status, 403);
  assert.match(lama.body.message, /24 jam/);
  assert.equal((await adm.post(`/pesanan/${b}/batal`, { alasan: 'admin koreksi' })).status, 200);
});

test('Midtrans: sesi dibuat, polling pending → lunas menerbitkan tiket + e-tiket Resend; webhook tidak dibutuhkan', async () => {
  const p = ctx.klien(P);
  ctx.mock.panggilan.length = 0;
  ctx.mock.emailTerkirim.length = 0;
  const r = await jual(p, 2, 'midtrans', { email: 'pembeli@tes.id' });
  assert.equal(r.status, 201, r.teks);
  const id = r.body.data.id;
  assert.equal(r.body.data.status_bayar, 'pending');
  assert.ok(r.body.data.payment_url.includes('midtrans'));
  assert.ok(ctx.mock.panggilan.some((c) => c.url.includes('/snap/v1/transactions')));
  const row = await ctx.models.Pesanan.findByPk(id);
  assert.equal(row.metode_bayar, 'midtrans');

  // Midtrans belum mengenal order (404) → tetap pending
  assert.equal((await p.get(`/pesanan/${id}/status`)).body.data.status_bayar, 'pending');
  // pembeli membayar
  ctx.mock.status[row.gateway_order_id] = {
    transaction_status: 'settlement', fraud_status: 'accept', payment_type: 'qris',
    gross_amount: Number(row.total_harga).toFixed(2), order_id: row.gateway_order_id,
  };
  assert.equal((await p.get(`/pesanan/${id}/status`)).body.data.status_bayar, 'lunas');
  assert.equal(await ctx.models.Tiket.count({ where: { pesanan_id: id, status: 'aktif' } }), 2);
  // polling berulang idempoten: tiket tidak ganda
  await p.get(`/pesanan/${id}/status`);
  assert.equal(await ctx.models.Tiket.count({ where: { pesanan_id: id } }), 2);
  await tunggu(300);
  assert.ok(ctx.mock.emailTerkirim.length >= 1, 'e-tiket dikirim lewat Resend (mock)');
  assert.deepEqual([].concat(ctx.mock.emailTerkirim[0].to), ['pembeli@tes.id']);
});

test('Midtrans: void pending menutup sesi (cancel) & mengembalikan stok; void lunas hanya admin dan menandai refund manual', async () => {
  const p = ctx.klien(P), adm = ctx.klien(admin);
  const before = await stok();
  const pend = (await jual(p, 2, 'midtrans')).body.data.id;
  assert.equal(await stok(), before + 2);
  ctx.mock.panggilan.length = 0;
  assert.equal((await p.post(`/pesanan/${pend}/batal`, { alasan: 'Pembeli tidak jadi' })).status, 200);
  assert.equal(await stok(), before);
  const rp = await ctx.models.Pesanan.findByPk(pend);
  assert.equal(rp.status_bayar, 'ditolak');
  assert.ok(rp.dibatalkan_pada);
  assert.ok(ctx.mock.panggilan.some((c) => c.url.endsWith('/cancel')));

  const lunas = (await jual(p, 1, 'midtrans')).body.data.id;
  const rl = await ctx.models.Pesanan.findByPk(lunas);
  ctx.mock.status[rl.gateway_order_id] = { transaction_status: 'settlement', fraud_status: 'accept', gross_amount: Number(rl.total_harga).toFixed(2), order_id: rl.gateway_order_id };
  await p.get(`/pesanan/${lunas}/status`);
  const tolak = await p.post(`/pesanan/${lunas}/batal`, { alasan: 'minta refund' });
  assert.equal(tolak.status, 403);
  const ok = await adm.post(`/pesanan/${lunas}/batal`, { alasan: 'refund disetujui' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.perlu_refund_manual, true);
});

test('Midtrans gagal membuat sesi → penjualan dibatalkan bersih (tanpa pesanan/stok menggantung)', async () => {
  const p = ctx.klien(P);
  const before = await stok();
  const rows = await ctx.models.Pesanan.count();
  ctx.mock.snapGagal = true;
  const r = await jual(p, 2, 'midtrans');
  ctx.mock.snapGagal = false;
  assert.ok(r.status >= 400, `status ${r.status}`);
  assert.equal(await stok(), before);
  const pending = await ctx.models.Pesanan.count({ where: { status_bayar: 'pending' } });
  assert.equal(pending, 0);
  assert.ok((await ctx.models.Pesanan.count()) >= rows);
});

test('Idempotency-Key: kirim ulang → transaksi yang sama (satu baris, stok sekali); serentak tetap satu', async () => {
  const p = ctx.klien(P);
  const before = await stok();
  const a = await jual(p, 2, 'tunai', {}, { 'Idempotency-Key': 'kunci-satu-12345' });
  const b = await jual(p, 2, 'tunai', {}, { 'Idempotency-Key': 'kunci-satu-12345' });
  assert.equal(a.status, 201);
  assert.ok([200, 201].includes(b.status));
  assert.equal(a.body.data.id, b.body.data.id);
  assert.equal(await stok(), before + 2);

  const serentak = await Promise.all(Array.from({ length: 8 }, () => jual(p, 1, 'tunai', {}, { 'Idempotency-Key': 'kunci-serentak-999' })));
  assert.ok(serentak.every((r) => [200, 201].includes(r.status)), serentak.map((r) => r.status).join(','));
  assert.equal(new Set(serentak.map((r) => r.body.data.id)).size, 1);
  assert.equal(await ctx.models.Pesanan.count({ where: { idempotency_key: 'kunci-serentak-999' } }), 1);
  assert.equal(await stok(), before + 3);

  const lain = await jual(p, 1, 'tunai', {}, { 'Idempotency-Key': 'kunci-beda-0001' });
  assert.notEqual(lain.body.data.id, a.body.data.id);
  assert.equal((await jual(p, 1, 'tunai', {}, { 'Idempotency-Key': 'x' })).status, 400); // terlalu pendek
});

test('row lock stok: penjualan serentak tidak pernah melebihi kuota', async () => {
  const p = ctx.klien(P);
  const k2 = await ctx.f.kategori(ev, { kuota: 3, harga: 10000 });
  const hasil = await Promise.all(
    Array.from({ length: 10 }, () => p.post('/pesanan', { event_id: ev.id, kategori_tiket_id: k2.id, jumlah: 1, nama_pembeli: 'Rama', metode_bayar: 'tunai' }))
  );
  assert.equal(hasil.filter((r) => r.status === 201).length, 3);
  assert.ok(hasil.filter((r) => r.status !== 201).every((r) => [400, 409].includes(r.status)), hasil.map((r) => r.status).join());
  assert.equal((await ctx.models.KategoriTiket.findByPk(k2.id)).terjual, 3);
});
