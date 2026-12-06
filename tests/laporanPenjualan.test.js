// Laporan penjualan semua kanal (online + offline): angka, filter, refund, CSV, hak akses.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mulai } = require('./helpers/setup');
const { buatPesananOnline, bayarOnline } = require('./helpers/online');

let ctx, admin, petugas, pelanggan, ev, kat, ev2, kat2;
const lap = (q = '') => ctx.api(admin).get(`/admin/laporan${q}`);
const csv = (q = '') => fetch(`${ctx.root}/admin/laporan/csv${q}`, { headers: { Authorization: `Bearer ${ctx.token(admin)}` } });

test.before(async () => {
  ctx = await mulai('laporan');
  admin = await ctx.f.user('admin', 'Admin Laporan');
  petugas = await ctx.f.user('admin_offline', 'Petugas Laporan');
  pelanggan = await ctx.f.user('pelanggan', 'Pelanggan Laporan');
  ev = await ctx.f.event({ nama_event: 'Konser Satu' });
  kat = await ctx.f.kategori(ev, { nama_kelas: 'Reguler', harga: 100000, kuota: 100 });
  ev2 = await ctx.f.event({ nama_event: 'Konser Dua' });
  kat2 = await ctx.f.kategori(ev2, { nama_kelas: 'VIP', harga: 500000, kuota: 100 });

  const jualOffline = (e, k, jumlah, metode, nama = 'Pembeli Loket') =>
    ctx.klien(petugas).post('/pesanan', { event_id: e.id, kategori_tiket_id: k.id, jumlah, nama_pembeli: nama, metode_bayar: metode });

  // ONLINE lunas: 2 tiket (200rb) + 1 tiket (100rb); 1 pending (tidak dihitung); 1 lunas lalu di-refund (100rb)
  await bayarOnline(ctx, await buatPesananOnline(ctx, pelanggan, ev, kat, 2));
  await bayarOnline(ctx, await buatPesananOnline(ctx, pelanggan, ev, kat, 1));
  await buatPesananOnline(ctx, pelanggan, ev, kat, 4);
  const direfund = await bayarOnline(ctx, await buatPesananOnline(ctx, pelanggan, ev, kat, 1));
  ctx.mock.refund = (b) => ({ http: 200, body: { status_code: '200', refund_key: b.refund_key } });
  assert.equal((await ctx.api(admin).post(`/pesanan/${direfund.id}/refund`, { alasan: 'tes laporan' })).status, 200);

  // OFFLINE: tunai 3 tiket (300rb, nama berbahaya untuk uji CSV), tunai di-void (100rb), event kedua tunai 1 tiket (500rb)
  assert.equal((await jualOffline(ev, kat, 3, 'tunai', '=HYPERLINK("http://jahat")')).status, 201);
  const void1 = await jualOffline(ev, kat, 1, 'tunai');
  assert.equal((await ctx.klien(petugas).post(`/pesanan/${void1.body.data.id}/batal`, { alasan: 'salah input' })).status, 200);
  assert.equal((await jualOffline(ev2, kat2, 1, 'tunai')).status, 201);
});
test.after(async () => { await ctx.selesai(); });

test('hanya admin; parameter salah ditolak 400', async () => {
  assert.equal((await ctx.api(null).get('/admin/laporan')).status, 401);
  assert.equal((await ctx.api(petugas).get('/admin/laporan')).status, 403);
  assert.equal((await ctx.api(pelanggan).get('/admin/laporan/csv')).status, 403);
  assert.equal((await lap('?channel=ngawur')).status, 400);
  assert.equal((await lap('?event_id=abc')).status, 400);
  assert.equal((await lap('?dari=besok')).status, 400);
  assert.equal((await csv('?jenis=ngawur')).status, 400);
});

test('semua kanal: total, per kanal, per metode, per event, per kategori cocok dengan hitungan manual', async () => {
  const r = await lap();
  assert.equal(r.status, 200, r.teks);
  const d = r.body.data;
  // lunas & tidak batal: online 200rb(2) + 100rb(1); offline 300rb(3) + 500rb(1)
  assert.deepEqual(d.total, { transaksi: 4, tiket: 7, pendapatan: 1100000 });
  assert.deepEqual(d.per_kanal, [
    { kanal: 'online', transaksi: 2, tiket: 3, pendapatan: 300000 },
    { kanal: 'offline', transaksi: 2, tiket: 4, pendapatan: 800000 },
  ]);
  assert.deepEqual(d.per_metode.map((m) => [m.metode, m.pendapatan]), [['tunai', 800000], ['midtrans', 300000], ['transfer_manual', 0]]);
  assert.deepEqual(d.per_event.map((e) => [e.nama_event, e.pendapatan]), [['Konser Satu', 600000], ['Konser Dua', 500000]]);
  assert.deepEqual(d.per_kategori.map((k) => [k.nama_kelas, k.tiket, k.pendapatan]), [['Reguler', 6, 600000], ['VIP', 1, 500000]].sort((a, b) => b[2] - a[2]));
  assert.equal(d.per_hari.length, 1);
  assert.equal(d.per_hari[0].pendapatan, 1100000);
  assert.equal(d.per_hari[0].pendapatan_online, 300000);
  assert.equal(d.per_hari[0].pendapatan_offline, 800000);
  // pesanan pending, void, dan refund TIDAK masuk pendapatan; pending tidak masuk "dibatalkan"
  assert.deepEqual(d.dibatalkan, { transaksi: 2, tiket: 2, pendapatan: 200000 });
  assert.equal(d.refund.transaksi, 2);
  assert.equal(d.refund.pendapatan, 200000);
  assert.deepEqual(d.refund.per_status.map((s) => [s.status, s.transaksi, s.pendapatan]), [['tunai', 1, 100000], ['menunggu', 0, 0], ['manual', 0, 0], ['berhasil', 1, 100000]]);
  assert.equal(d.refund.belum_selesai, 0);
});

test('angka laporan sama dengan hitungan langsung di database', async () => {
  const q = await ctx.db.query("SELECT COALESCE(SUM(total_harga),0)::float AS s, COUNT(*)::int AS n FROM pesanan WHERE status_bayar='lunas' AND dibatalkan_pada IS NULL");
  const d = (await lap()).body.data;
  assert.equal(d.total.pendapatan, q.rows[0].s);
  assert.equal(d.total.transaksi, q.rows[0].n);
});

test('filter kanal, acara, dan periode', async () => {
  const on = (await lap('?channel=online')).body.data;
  assert.deepEqual(on.total, { transaksi: 2, tiket: 3, pendapatan: 300000 });
  assert.equal(on.refund.transaksi, 1); // hanya refund online
  const off = (await lap('?channel=offline')).body.data;
  assert.deepEqual(off.total, { transaksi: 2, tiket: 4, pendapatan: 800000 });
  assert.equal(off.refund.per_status.find((s) => s.status === 'tunai').transaksi, 1);

  const e2 = (await lap(`?event_id=${ev2.id}`)).body.data;
  assert.deepEqual(e2.total, { transaksi: 1, tiket: 1, pendapatan: 500000 });
  assert.equal(e2.refund.transaksi, 0);
  assert.equal((await lap(`?event_id=${ev2.id}&channel=online`)).body.data.total.pendapatan, 0);

  const wib = (d) => new Date(d.getTime() + 7 * 3600000).toISOString().slice(0, 10);
  const hariIni = wib(new Date());
  const besok = wib(new Date(Date.now() + 86400000));
  const kemarin = wib(new Date(Date.now() - 86400000));
  assert.equal((await lap(`?dari=${hariIni}&sampai=${hariIni}`)).body.data.total.pendapatan, 1100000);
  assert.equal((await lap(`?dari=${besok}`)).body.data.total.pendapatan, 0);
  assert.equal((await lap(`?sampai=${kemarin}`)).body.data.total.pendapatan, 0);
  assert.equal((await lap(`?dari=${besok}`)).body.data.refund.transaksi, 0);
});

test('CSV penjualan: satu baris per pesanan lunas, BOM, kanal/metode, sel berbahaya dinetralkan', async () => {
  const r = await csv();
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/csv/);
  assert.match(r.headers.get('content-disposition'), /laporan-penjualan-semua-kanal-\d{4}-\d{2}-\d{2}\.csv/);
  const buf = Buffer.from(await r.arrayBuffer());
  assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf]); // BOM UTF-8 agar Excel membaca benar
  const teks = buf.toString('utf8');
  assert.ok(teks.replace('\uFEFF', '').startsWith('"No"'));
  const baris = teks.replace('\uFEFF', '').split('\r\n');
  assert.equal(baris.length, 1 + 4);
  assert.ok(baris.some((b) => b.includes('"online"') && b.includes('"Midtrans"')));
  assert.ok(baris.some((b) => b.includes('"offline"') && b.includes('"Tunai"')));
  assert.ok(teks.includes(`"'=HYPERLINK(""http://jahat"")"`));
  assert.ok(!teks.includes('"=HYPERLINK'));
  // filter dipakai juga di CSV
  const off = (await (await csv('?channel=offline')).text()).replace('\uFEFF', '').split('\r\n');
  assert.equal(off.length, 1 + 2);
});

test('CSV refund: satu baris per pesanan yang dibatalkan/di-refund, memuat status & alasan', async () => {
  const teks = await (await csv('?jenis=refund')).text();
  const baris = teks.replace('\uFEFF', '').split('\r\n');
  assert.equal(baris.length, 1 + 2);
  assert.ok(baris[0].includes('"Status refund"'));
  assert.ok(baris.some((b) => b.includes('"berhasil"') && b.includes('tes laporan')));
  assert.ok(baris.some((b) => b.includes('"tunai"') && b.includes('salah input')));
});
