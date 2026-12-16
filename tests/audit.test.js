// Catatan audit: siapa menyetujui pembayaran, perubahan harga/kuota/event/artis, shift, penugasan; sifat append-only dan atomik.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mulai } = require('./helpers/setup');
const { buatPesananOnline, bayarOnline } = require('./helpers/online');

let ctx, admin, petugas, pelanggan, ev, kat;
const log = (where) => ctx.models.AuditLog.findAll({ where, order: [['id', 'ASC']] });

test.before(async () => {
  ctx = await mulai('audit');
  admin = await ctx.f.user('admin', 'Admin Audit');
  petugas = await ctx.f.user('admin_offline', 'Petugas Audit');
  pelanggan = await ctx.f.user('pelanggan', 'Pelanggan Audit');
  ev = await ctx.f.event();
  kat = await ctx.f.kategori(ev, { harga: 100000, kuota: 50 });
});
test.after(async () => { await ctx.selesai(); });

test('setujui pembayaran Midtrans yang belum tercatat bayar: wajib catatan; tersimpan siapa/kapan/catatan + ditandai override di audit', async () => {
  const p = await buatPesananOnline(ctx, pelanggan, ev, kat, 2);
  const a = ctx.api(admin);
  const tanpa = await a.patch(`/pesanan/${p.id}/verifikasi`, { aksi: 'setujui' });
  assert.equal(tanpa.status, 400);
  assert.match(tanpa.body.message, /catatan/);
  assert.equal((await a.patch(`/pesanan/${p.id}/verifikasi`, { aksi: 'setujui', catatan: 'ok' })).status, 400);
  assert.equal((await p.reload()).status_bayar, 'pending');
  assert.equal(await ctx.models.Tiket.count({ where: { pesanan_id: p.id } }), 0);

  const ok = await a.patch(`/pesanan/${p.id}/verifikasi`, { aksi: 'setujui', catatan: 'Bukti transfer dicek manual' });
  assert.equal(ok.status, 200, ok.teks);
  assert.equal(ok.body.data.verifikator.nama, 'Admin Audit');
  const row = await p.reload();
  assert.equal(row.status_bayar, 'lunas');
  assert.equal(row.diverifikasi_oleh, admin.id);
  assert.ok(row.diverifikasi_pada);
  assert.equal(row.catatan_verifikasi, 'Bukti transfer dicek manual');
  assert.equal(await ctx.models.Tiket.count({ where: { pesanan_id: p.id, status: 'aktif' } }), 2);

  const [e] = await log({ aksi: 'pesanan.verifikasi_setujui', entitas_id: p.id });
  assert.equal(e.user_id, admin.id);
  assert.equal(e.sesudah.override_gateway, true);
  assert.match(e.ringkasan, /TANPA pembayaran tercatat di payment gateway/);
  assert.match(e.ringkasan, /Bukti transfer dicek manual/);

  // klik ulang: tidak ada audit ganda dan tiket tidak ganda
  assert.equal((await a.patch(`/pesanan/${p.id}/verifikasi`, { aksi: 'setujui', catatan: 'klik lagi ya' })).status, 400);
  assert.equal((await log({ aksi: 'pesanan.verifikasi_setujui', entitas_id: p.id })).length, 1);
  assert.equal(await ctx.models.Tiket.count({ where: { pesanan_id: p.id } }), 2);
});

test('setujui pembayaran yang SUDAH settlement di Midtrans: tanpa catatan, bukan override', async () => {
  const p = await buatPesananOnline(ctx, pelanggan, ev, kat, 1);
  ctx.mock.status[p.gateway_order_id] = { transaction_status: 'settlement', fraud_status: 'accept', gross_amount: Number(p.total_harga).toFixed(2), order_id: p.gateway_order_id };
  const r = await ctx.api(admin).patch(`/pesanan/${p.id}/verifikasi`, { aksi: 'setujui' });
  assert.equal(r.status, 200, r.teks);
  const [e] = await log({ aksi: 'pesanan.verifikasi_setujui', entitas_id: p.id });
  assert.equal(e.sesudah.override_gateway, false);
  assert.equal((await p.reload()).diverifikasi_oleh, admin.id);
});

test('tolak pembayaran: tercatat, kuota kembali, sesi Midtrans ditutup supaya tidak bisa dibayar setelah ditolak', async () => {
  const sebelum = (await ctx.models.KategoriTiket.findByPk(kat.id)).terjual;
  const p = await buatPesananOnline(ctx, pelanggan, ev, kat, 3);
  assert.equal((await ctx.models.KategoriTiket.findByPk(kat.id)).terjual, sebelum + 3);
  ctx.mock.panggilan.length = 0;
  const r = await ctx.api(admin).patch(`/pesanan/${p.id}/verifikasi`, { aksi: 'tolak', catatan: 'Nominal tidak sesuai' });
  assert.equal(r.status, 200);
  const row = await p.reload();
  assert.equal(row.status_bayar, 'ditolak');
  assert.equal(row.diverifikasi_oleh, admin.id);
  assert.equal((await ctx.models.KategoriTiket.findByPk(kat.id)).terjual, sebelum);
  assert.ok(ctx.mock.panggilan.some((c) => c.url.endsWith('/cancel') && c.url.includes(encodeURIComponent(p.gateway_order_id))));
  assert.equal((await log({ aksi: 'pesanan.verifikasi_tolak', entitas_id: p.id })).length, 1);
  assert.equal((await ctx.api(admin).patch(`/pesanan/${p.id}/verifikasi`, { aksi: 'tolak' })).status, 400);
  assert.equal((await ctx.api(pelanggan).patch(`/pesanan/${p.id}/verifikasi`, { aksi: 'setujui' })).status, 403);
});

test('ubah kategori tiket: harga & kuota tercatat sebelum→sesudah; tanpa perubahan atau ditolak = tanpa catatan', async () => {
  const k = await ctx.f.kategori(ev, { nama_kelas: 'VIP Audit', harga: 500000, kuota: 20 });
  const a = ctx.api(admin);
  const r = await a.put(`/kategori-tiket/${k.id}`, { harga: 650000, kuota: 30 });
  assert.equal(r.status, 200, r.teks);
  const [e] = await log({ aksi: 'kategori.ubah', entitas_id: k.id });
  assert.deepEqual(e.sebelum, { harga: 500000, kuota: 20 });
  assert.deepEqual(e.sesudah, { harga: 650000, kuota: 30 });
  assert.match(e.ringkasan, /Rp 500\.000 → Rp 650\.000/);
  assert.equal(e.user_id, admin.id);

  assert.equal((await a.put(`/kategori-tiket/${k.id}`, { harga: 650000, kuota: 30 })).status, 200); // sama persis
  assert.equal((await log({ aksi: 'kategori.ubah', entitas_id: k.id })).length, 1);
  await ctx.models.KategoriTiket.update({ terjual: 10 }, { where: { id: k.id } });
  assert.equal((await a.put(`/kategori-tiket/${k.id}`, { kuota: 5 })).status, 400);
  assert.equal((await log({ aksi: 'kategori.ubah', entitas_id: k.id })).length, 1);
  assert.equal((await ctx.api(petugas).put(`/kategori-tiket/${k.id}`, { harga: 1 })).status, 403);

  const baru = await a.post('/kategori-tiket', { event_id: ev.id, nama_kelas: 'Festival Audit', harga: 250000, kuota: 100 });
  assert.equal(baru.status, 201);
  assert.equal((await log({ aksi: 'kategori.buat', entitas_id: baru.body.data.id })).length, 1);
  assert.equal((await a.delete(`/kategori-tiket/${baru.body.data.id}`)).status, 200);
  const [h] = await log({ aksi: 'kategori.hapus', entitas_id: baru.body.data.id });
  assert.equal(h.sebelum.harga, 250000);
});

test('event: buat, ubah (hanya field berubah), tutup, buka, hapus tercatat; artis buat/ubah/hapus tercatat', async () => {
  const a = ctx.api(admin);
  const artis = await a.post('/artis', { nama: 'Artis Audit', genre: 'Pop' });
  assert.equal(artis.status, 201, artis.teks);
  const aid = artis.body.data.id;
  assert.equal((await a.put(`/artis/${aid}`, { genre: 'Rock' })).status, 200);
  const [ua] = await log({ aksi: 'artis.ubah', entitas_id: aid });
  assert.deepEqual(ua.sebelum, { genre: 'Pop' });
  assert.deepEqual(ua.sesudah, { genre: 'Rock' });

  const e = await a.post('/event', { nama_event: 'Konser Audit', tanggal: '2027-03-01T19:00', lokasi: 'Jakarta', artis_id: aid });
  assert.equal(e.status, 201, e.teks);
  const eid = e.body.data.id;
  assert.equal((await log({ aksi: 'event.buat', entitas_id: eid })).length, 1);

  assert.equal((await a.put(`/event/${eid}`, { lokasi: 'Bandung' })).status, 200);
  const [ue] = await log({ aksi: 'event.ubah', entitas_id: eid });
  assert.deepEqual(ue.sebelum, { lokasi: 'Jakarta' });
  assert.deepEqual(ue.sesudah, { lokasi: 'Bandung' });

  assert.equal((await a.patch(`/event/${eid}/tutup`)).status, 200);
  assert.equal((await a.patch(`/event/${eid}/buka`)).status, 200);
  const sw = await log({ aksi: ['event.tutup', 'event.buka'], entitas_id: eid });
  assert.deepEqual(sw.map((x) => [x.aksi, x.sebelum.status, x.sesudah.status]), [['event.tutup', 'aktif', 'ditutup'], ['event.buka', 'ditutup', 'aktif']]);

  assert.equal((await a.delete(`/event/${eid}`)).status, 200);
  assert.equal((await log({ aksi: 'event.hapus', entitas_id: eid })).length, 1);
  assert.equal((await a.delete(`/artis/${aid}`)).status, 200);
  assert.equal((await log({ aksi: 'artis.hapus', entitas_id: aid })).length, 1);
});

test('penugasan petugas dan penutupan shift oleh admin tercatat', async () => {
  const a = ctx.api(admin);
  const e2 = await ctx.f.event();
  assert.equal((await a.post(`/offline/event/${e2.id}/petugas`, { user_id: petugas.id })).status, 201);
  assert.equal((await a.delete(`/offline/event/${e2.id}/petugas/${petugas.id}?konfirmasi=1`)).status, 200);
  const pt = await log({ aksi: ['penugasan.tambah', 'penugasan.cabut'], entitas_id: e2.id });
  assert.deepEqual(pt.map((x) => x.aksi), ['penugasan.tambah', 'penugasan.cabut']);
  assert.match(pt[0].ringkasan, /Petugas Audit/);

  const klienP = ctx.klien(petugas);
  const buka = await klienP.post('/shift/buka', { kas_awal: 100000 });
  assert.equal(buka.status, 201, buka.teks);
  const tutup = await a.post(`/offline/shift/${buka.body.data.id}/tutup`, { kas_tunai_hitung: 90000, catatan: 'uang kurang 10rb' });
  assert.equal(tutup.status, 200, tutup.teks);
  const [s] = await log({ aksi: 'shift.tutup_admin', entitas_id: buka.body.data.id });
  assert.equal(s.user_id, admin.id);
  assert.match(s.ringkasan, /KURANG Rp 10\.000/);
  assert.equal(s.sesudah.selisih, -10000);
});

test('GET /api/admin/audit: hanya admin; filter entitas/aksi (awalan)/user/tanggal/pencarian; paging; parameter salah 400', async () => {
  assert.equal((await ctx.api(petugas).get('/admin/audit')).status, 403);
  assert.equal((await ctx.api(null).get('/admin/audit')).status, 401);
  const a = ctx.api(admin);
  const semua = await a.get('/admin/audit?limit=5');
  assert.equal(semua.status, 200);
  assert.equal(semua.body.data.length, 5);
  assert.ok(semua.body.total > 5);
  const waktu = semua.body.data.map((x) => new Date(x.waktu).getTime());
  assert.deepEqual([...waktu].sort((x, y) => y - x), waktu); // terbaru dulu
  assert.equal(typeof semua.body.data[0].id, 'number');

  const awalan = await a.get('/admin/audit?aksi=kategori.&limit=200');
  assert.ok(awalan.body.data.length >= 3 && awalan.body.data.every((x) => x.aksi.startsWith('kategori.')));
  assert.ok((await a.get('/admin/audit?aksi=event.tutup')).body.data.every((x) => x.aksi === 'event.tutup'));
  assert.ok((await a.get('/admin/audit?entitas=pesanan&limit=200')).body.data.every((x) => x.entitas === 'pesanan'));
  const olehAdmin = await a.get(`/admin/audit?user_id=${admin.id}&limit=200`);
  assert.ok(olehAdmin.body.data.length > 0 && olehAdmin.body.data.every((x) => x.user_id === admin.id));
  assert.ok((await a.get('/admin/audit?q=override&limit=200')).body.data.length >= 1);
  assert.equal((await a.get('/admin/audit?dari=2000-01-01&sampai=2000-01-02')).body.total, 0);
  const hariIni = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  assert.ok((await a.get(`/admin/audit?dari=${hariIni}&sampai=${hariIni}`)).body.total > 0);
  const hal2 = await a.get('/admin/audit?limit=5&page=2');
  assert.notEqual(hal2.body.data[0].id, semua.body.data[0].id);
  assert.equal((await a.get('/admin/audit?user_id=abc')).status, 400);
  assert.equal((await a.get('/admin/audit?dari=besok')).status, 400);
});

test('audit_log append-only: UPDATE/DELETE ditolak database (SQL langsung maupun lewat model)', async () => {
  await assert.rejects(ctx.db.query("UPDATE audit_log SET ringkasan = 'diubah'"), /append-only/);
  await assert.rejects(ctx.db.query('DELETE FROM audit_log'), /append-only/);
  const satu = await ctx.models.AuditLog.findOne();
  await assert.rejects(satu.update({ ringkasan: 'diubah' }), /append-only/);
  await assert.rejects(satu.destroy(), /append-only/);
  assert.ok((await ctx.models.AuditLog.count()) > 0);
});

test('atomik: bila catatan audit gagal ditulis, aksinya ikut dibatalkan (harga tidak berubah)', async () => {
  const k = await ctx.f.kategori(ev, { nama_kelas: 'Atomik', harga: 111000, kuota: 10 });
  const asli = ctx.models.AuditLog.create;
  ctx.models.AuditLog.create = async () => { throw new Error('disk penuh'); };
  try {
    const r = await ctx.api(admin).put(`/kategori-tiket/${k.id}`, { harga: 999000 });
    assert.equal(r.status, 500);
  } finally {
    ctx.models.AuditLog.create = asli;
  }
  assert.equal(Number((await ctx.models.KategoriTiket.findByPk(k.id)).harga), 111000);
});
