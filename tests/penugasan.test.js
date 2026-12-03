// Aturan penugasan petugas ke event: akses jual, daftar event loket, riwayat/dashboard, endpoint admin.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mulai } = require('./helpers/setup');

let ctx, admin, A, B, kat1, kat2, ev1, ev2;
const jual = (cl, ev, kat, extra = {}) =>
  cl.post('/pesanan', { event_id: ev.id, kategori_tiket_id: kat.id, jumlah: 1, nama_pembeli: 'Budi', metode_bayar: 'tunai', ...extra });
const idsEvent = (res) => res.body.data.map((e) => e.id).sort((x, y) => x - y);

test.before(async () => {
  ctx = await mulai('penugasan');
  const { f } = ctx;
  admin = await f.user('admin', 'Admin');
  A = await f.user('admin_offline', 'Petugas A');
  B = await f.user('admin_offline', 'Petugas B');
  ev1 = await f.event({ nama_event: 'Event 1' });
  ev2 = await f.event({ nama_event: 'Event 2' });
  kat1 = await f.kategori(ev1, { kuota: 50 });
  kat2 = await f.kategori(ev2, { kuota: 50 });
});
test.after(async () => { await ctx.selesai(); });

test('kompatibilitas: event tanpa petugas terbuka untuk semua admin_offline (daftar event + jual)', async () => {
  const a = ctx.klien(A), b = ctx.klien(B);
  assert.deepEqual(idsEvent(await a.get('/event')), [ev1.id, ev2.id]);
  assert.deepEqual(idsEvent(await b.get('/event')), [ev1.id, ev2.id]);
  assert.equal((await jual(a, ev1, kat1)).status, 201);
  assert.equal((await jual(b, ev2, kat2)).status, 201);
});

test('setelah ditugaskan: hanya petugas itu yang melihat & menjual event; event lain tetap terbuka', async () => {
  const adm = ctx.klien(admin), a = ctx.klien(A), b = ctx.klien(B);
  const tambah = await adm.post(`/event/${ev1.id}/petugas`, { user_id: A.id });
  assert.equal(tambah.status, 201);
  assert.equal(tambah.body.data.terbuka_untuk_semua, false);

  assert.deepEqual(idsEvent(await a.get('/event')), [ev1.id, ev2.id]);
  assert.deepEqual(idsEvent(await b.get('/event')), [ev2.id]); // ev1 hilang bagi B

  const ditolak = await jual(b, ev1, kat1);
  assert.equal(ditolak.status, 403);
  assert.match(ditolak.body.message, /tidak ditugaskan/i);
  // stok tidak berubah karena penjualan B ditolak
  const sisa = await ctx.models.KategoriTiket.findByPk(kat1.id);
  assert.equal(sisa.terjual, 1); // hanya penjualan A sebelumnya

  assert.equal((await jual(a, ev1, kat1)).status, 201);
  assert.equal((await jual(adm, ev1, kat1)).status, 201); // admin bebas
  assert.equal((await jual(b, ev2, kat2)).status, 201); // event tanpa petugas tetap terbuka
});

test('admin melihat semua event lewat /event; event ditutup / lewat hari tidak tampil di loket', async () => {
  const { f } = ctx;
  const lalu = await f.event({ nama_event: 'Sudah lewat', tanggal: new Date(Date.now() - 3 * 86400000) });
  const tutup = await f.event({ nama_event: 'Ditutup', status: 'ditutup' });
  const adm = ctx.klien(admin);
  const ids = idsEvent(await adm.get('/event'));
  assert.ok(ids.includes(ev1.id) && ids.includes(ev2.id));
  assert.ok(!ids.includes(lalu.id) && !ids.includes(tutup.id));
  const data = (await ctx.klien(A).get('/event')).body.data;
  assert.ok(data.find((e) => e.id === ev1.id).kategori_tiket.length === 1); // bentuk sama dgn GET /api/event
});

test('riwayat, dashboard, detail, status, dan batal ikut dibatasi penugasan', async () => {
  const a = ctx.klien(A), b = ctx.klien(B), adm = ctx.klien(admin);
  // B menjual di ev2 (terbuka) - tampil. A pernah menjual di ev1.
  const riwayatA = await a.get('/pesanan');
  assert.ok(riwayatA.body.data.every((p) => p.event_id === ev1.id || p.event_id === ev2.id));
  const idTrxA = riwayatA.body.data.find((p) => p.event_id === ev1.id).id;

  // A juga menjual di ev2 (terbuka) supaya daftar A tidak kosong setelah ev1 dicabut (menghindari asersi hampa)
  assert.equal((await jual(a, ev2, kat2)).status, 201);

  // Cabut A dari ev1 dengan menugaskan B sebagai pengganti: A tidak lagi bertugas di ev1
  await adm.post(`/event/${ev1.id}/petugas`, { user_id: B.id });
  assert.equal((await adm.delete(`/event/${ev1.id}/petugas/${A.id}`)).status, 200); // masih ada B → tanpa konfirmasi

  const riwayatA2 = await a.get('/pesanan');
  assert.ok(riwayatA2.body.data.length >= 1);
  assert.ok(riwayatA2.body.data.every((p) => p.event_id === ev2.id), 'hanya transaksi ev2 yang tampil bagi A');
  assert.equal((await a.get(`/pesanan/${idTrxA}`)).status, 404);
  assert.equal((await a.get(`/pesanan/${idTrxA}/status`)).status, 404);
  assert.equal((await a.post(`/pesanan/${idTrxA}/batal`, { alasan: 'coba batal' })).status, 404);

  // admin tetap melihatnya
  assert.equal((await adm.get(`/pesanan/${idTrxA}`)).status, 200);
  const semua = await adm.get('/pesanan?limit=200');
  assert.ok(semua.body.data.some((p) => p.id === idTrxA));

  // dashboard A: hitungan hanya event yang boleh
  const dashA = (await a.get('/dashboard')).body.data;
  const hitungManual = await ctx.models.Pesanan.count({ where: { dibuat_oleh: A.id, event_id: ev2.id, status_bayar: 'lunas' } });
  assert.equal(dashA.ringkasan.total_transaksi_offline, hitungManual);
  assert.ok(hitungManual >= 1);
  assert.ok(dashA.transaksi_terbaru.length >= 1 && dashA.transaksi_terbaru.every((p) => p.event_id === ev2.id));
  // B kini bertugas di ev1 dan melihat miliknya sendiri saja (bukan transaksi A)
  assert.ok((await b.get('/pesanan')).body.data.every((p) => p.dibuat_oleh === B.id));
});

test('endpoint admin: hanya admin; validasi role/ID; tambah idempoten; daftar; cabut', async () => {
  const { f } = ctx;
  const ev = await f.event({ nama_event: 'Event Admin' });
  const pelanggan = await f.user('pelanggan');
  const C = await f.user('admin_offline', 'Petugas C');
  const adm = ctx.klien(admin), a = ctx.klien(A);

  // bukan admin → 403 untuk semua endpoint pengelolaan
  assert.equal((await a.get(`/event/${ev.id}/petugas`)).status, 403);
  assert.equal((await a.post(`/event/${ev.id}/petugas`, { user_id: A.id })).status, 403);
  assert.equal((await a.delete(`/event/${ev.id}/petugas/${A.id}`)).status, 403);
  assert.equal((await a.get('/petugas')).status, 403);
  assert.equal((await a.get('/penugasan')).status, 403);
  assert.equal((await ctx.klien(pelanggan).get('/event')).status, 403);
  assert.equal((await ctx.klien(null).get('/event')).status, 401);

  // validasi
  assert.equal((await adm.post(`/event/${ev.id}/petugas`, {})).status, 400);
  assert.equal((await adm.post(`/event/${ev.id}/petugas`, { user_id: 'abc' })).status, 400);
  assert.equal((await adm.post(`/event/${ev.id}/petugas`, { user_id: pelanggan.id })).status, 400);
  assert.equal((await adm.post(`/event/${ev.id}/petugas`, { user_id: admin.id })).status, 400);
  assert.equal((await adm.post(`/event/${ev.id}/petugas`, { user_id: 999999 })).status, 404);
  assert.equal((await adm.post('/event/999999/petugas', { user_id: C.id })).status, 404);
  assert.equal((await adm.get('/event/abc/petugas')).status, 404);

  // list kandidat petugas: hanya admin_offline
  const kandidat = (await adm.get('/petugas')).body.data.map((u) => u.id);
  assert.ok(kandidat.includes(A.id) && kandidat.includes(C.id));
  assert.ok(!kandidat.includes(pelanggan.id) && !kandidat.includes(admin.id));

  // tambah: pertama 201, kedua 200 (idempoten), tetap satu baris
  assert.equal((await adm.post(`/event/${ev.id}/petugas`, { user_ids: [C.id, A.id] })).body.ditambahkan, 2);
  const ulang = await adm.post(`/event/${ev.id}/petugas`, { user_id: C.id });
  assert.equal(ulang.status, 200);
  assert.equal(ulang.body.ditambahkan, 0);
  const daftar = (await adm.get(`/event/${ev.id}/petugas`)).body.data;
  assert.equal(daftar.petugas.length, 2);
  assert.equal(daftar.petugas[0].ditugaskan_oleh, 'Admin');
  assert.equal(await ctx.models.EventPetugas.count({ where: { event_id: ev.id } }), 2);

  // ringkasan per event
  const ringkas = (await adm.get('/penugasan')).body;
  assert.equal(ringkas.data.find((r) => r.event_id === ev.id).jumlah_petugas, 2);
  assert.equal(ringkas.data.find((r) => r.event_id === ev2.id).jumlah_petugas, 0);

  // cabut: ada petugas lain → langsung; cabut yang terakhir → 409 tanpa konfirmasi
  assert.equal((await adm.delete(`/event/${ev.id}/petugas/${A.id}`)).status, 200);
  assert.equal((await adm.delete(`/event/${ev.id}/petugas/${A.id}`)).status, 404); // sudah tak ada
  const terakhir = await adm.delete(`/event/${ev.id}/petugas/${C.id}`);
  assert.equal(terakhir.status, 409);
  assert.equal(terakhir.body.kode, 'PETUGAS_TERAKHIR');
  assert.equal(await ctx.models.EventPetugas.count({ where: { event_id: ev.id } }), 1);
  const ok = await adm.delete(`/event/${ev.id}/petugas/${C.id}?konfirmasi=1`);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.terbuka_untuk_semua, true);
});

test('mode tertutup (OFFLINE_EVENT_TANPA_PETUGAS=tertutup): event tanpa petugas tidak bisa dijual admin_offline', async () => {
  process.env.OFFLINE_EVENT_TANPA_PETUGAS = 'tertutup';
  try {
    const { f } = ctx;
    const ev = await f.event({ nama_event: 'Tertutup' });
    const kat = await f.kategori(ev);
    const C = await f.user('admin_offline');
    const c = ctx.klien(C), adm = ctx.klien(admin);
    assert.ok(!idsEvent(await c.get('/event')).includes(ev.id));
    assert.equal((await jual(c, ev, kat)).status, 403);
    assert.ok(idsEvent(await adm.get('/event')).includes(ev.id)); // admin tetap bebas
    assert.equal((await jual(adm, ev, kat)).status, 201);
    // setelah ditugaskan → bisa; mencabut yang terakhir tidak butuh konfirmasi (tidak membuka akses)
    await adm.post(`/event/${ev.id}/petugas`, { user_id: C.id });
    assert.equal((await jual(c, ev, kat)).status, 201);
    assert.equal((await adm.delete(`/event/${ev.id}/petugas/${C.id}`)).status, 200);
    assert.equal((await jual(c, ev, kat)).status, 403);
  } finally {
    delete process.env.OFFLINE_EVENT_TANPA_PETUGAS;
  }
});

test('penjualan serentak oleh petugas yang tidak ditugaskan tidak pernah mengurangi stok', async () => {
  const { f } = ctx;
  const ev = await f.event();
  const kat = await f.kategori(ev, { kuota: 10 });
  const D = await f.user('admin_offline');
  const E = await f.user('admin_offline');
  await ctx.klien(admin).post(`/event/${ev.id}/petugas`, { user_id: D.id });
  const hasil = await Promise.all(Array.from({ length: 6 }, () => jual(ctx.klien(E), ev, kat)));
  assert.ok(hasil.every((r) => r.status === 403));
  assert.equal((await ctx.models.KategoriTiket.findByPk(kat.id)).terjual, 0);
});
