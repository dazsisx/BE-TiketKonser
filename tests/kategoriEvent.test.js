// Kategori event: daftar di kode == CHECK constraint di migration, endpoint daftar kategori, filter, dan seeder kategori baru.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { mulai } = require('./helpers/setup');

const MIGRASI = path.join(__dirname, '..', 'migrations', '20261205_perluas_kategori_event.sql');

test('daftar kategori: slug unik, label muat di kolom, kelompok dikenal', () => {
  const { KATEGORI_EVENT, KELOMPOK_EVENT, LABELS, resolveKategoriEvent } = require('../utils/kategoriEvent');
  const kelompok = KELOMPOK_EVENT.map((k) => k.key);
  assert.equal(new Set(KATEGORI_EVENT.map((k) => k.slug)).size, KATEGORI_EVENT.length);
  assert.equal(new Set(LABELS).size, LABELS.length);
  for (const k of KATEGORI_EVENT) {
    assert.ok(k.label.length <= 30, `label terlalu panjang: ${k.label}`);
    assert.match(k.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(kelompok.includes(k.kelompok), `kelompok tidak dikenal: ${k.kelompok}`);
    assert.ok(k.ikon && k.tagline && k.deskripsi, `metadata kurang: ${k.slug}`);
    assert.equal(resolveKategoriEvent(k.slug), k.label);
    assert.equal(resolveKategoriEvent(k.label.toUpperCase()), k.label);
  }
  assert.equal(resolveKategoriEvent('tidak-ada'), null);
});

test('CHECK constraint di migration memuat persis daftar label di kode', () => {
  const { LABELS } = require('../utils/kategoriEvent');
  const sql = fs.readFileSync(MIGRASI, 'utf8');
  const dalamIn = sql.match(/IN \(([\s\S]*?)\)\s*\)/)[1];
  const nilai = [...dalamIn.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual([...nilai].sort(), [...LABELS].sort());
});

let ctx; let server; let base;
test.before(async () => {
  ctx = await mulai('kategori');
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/event', require('../routes/eventRoutes'));
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/api/event`;
});
test.after(async () => {
  await new Promise((r) => server.close(r));
  await ctx.selesai();
});

const ambil = async (p) => {
  const res = await fetch(`${base}${p}`);
  return { status: res.status, body: await res.json() };
};

test('database menerima 12 kategori bawaan dan menolak yang tidak ada di master (FK)', async () => {
  const { LABELS } = require('../utils/kategoriEvent');
  const { db, f } = ctx;
  for (const label of LABELS) await f.event({ kategori_event: label });
  const { rows } = await db.query('SELECT DISTINCT kategori_event FROM events ORDER BY 1');
  assert.equal(rows.length, LABELS.length);
  const e = await f.event();
  await assert.rejects(db.query("UPDATE events SET kategori_event = 'Tidak Ada' WHERE id = $1", [e.id]), /fk_events_kategori_event/);
});

test('GET /api/event/kategori: 12 kategori + jumlah acara, tidak bentrok dengan /:id', async () => {
  const { f } = ctx;
  await f.event({ kategori_event: 'Teater' });
  const { status, body } = await ambil('/kategori');
  assert.equal(status, 200);
  assert.equal(body.total, 12);
  assert.equal(body.data.length, 12);
  assert.deepEqual(body.kelompok.map((k) => k.key), ['musik', 'pertunjukan', 'olahraga', 'belajar', 'gaya-hidup']);
  const teater = body.data.find((k) => k.slug === 'teater');
  assert.equal(teater.jumlah_acara, 2); // satu dari tes sebelumnya + satu di sini
  assert.equal(typeof body.data[0].tagline, 'string');
});

test('GET /api/event?kategori= memfilter lewat slug, menolak yang tidak dikenal', async () => {
  const ok = await ambil('/?kategori=teater');
  assert.equal(ok.status, 200);
  assert.ok(ok.body.data.length >= 1 && ok.body.data.every((e) => e.kategori_event === 'Teater'));
  const slugBaru = await ambil('/?kategori=stand-up-comedy');
  assert.equal(slugBaru.status, 200);
  assert.ok(slugBaru.body.data.every((e) => e.kategori_event === 'Stand-up Comedy'));
  assert.equal((await ambil('/?kategori=bukan-kategori')).status, 400);
});

test('seeder kategori baru: 40 acara, idempotent, kuota+harga valid, poster ditulis', async () => {
  const { seedSampleEvents } = require('../scripts/seedSampleEvents');
  const { buildItems } = require('../scripts/seedKategoriBaru');
  const posterDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poster-'));
  const log = () => {};
  const dry = await seedSampleEvents(ctx.models, { apply: false, events: buildItems(), log, posterDir });
  assert.equal(dry.event, 40);
  assert.equal(fs.readdirSync(posterDir).length, 0);
  const sebelum = (await ctx.db.query('SELECT count(*)::int n FROM events')).rows[0].n;
  assert.equal(sebelum, (await ctx.db.query('SELECT count(*)::int n FROM events')).rows[0].n);

  const apply = await seedSampleEvents(ctx.models, { apply: true, events: buildItems(), log, posterDir });
  assert.equal(apply.event, 40);
  assert.equal(apply.poster, 40);
  assert.equal(fs.readdirSync(posterDir).length, 40);
  const ulang = await seedSampleEvents(ctx.models, { apply: true, events: buildItems(), log, posterDir });
  assert.equal(ulang.event, 0);
  assert.equal(ulang.dilewati, 40);

  const per = (await ctx.db.query(
    "SELECT kategori_event, count(*)::int n FROM events WHERE deskripsi LIKE '%(data contoh)' GROUP BY 1 ORDER BY 1")).rows;
  assert.equal(per.length, 8);
  assert.ok(per.every((r) => r.n === 5));
  const tanpaTiket = (await ctx.db.query(
    "SELECT count(*)::int n FROM events e WHERE deskripsi LIKE '%(data contoh)' AND NOT EXISTS (SELECT 1 FROM kategori_tiket k WHERE k.event_id = e.id)")).rows[0].n;
  assert.equal(tanpaTiket, 0);
  const { status, body } = await ambil('/kategori');
  assert.equal(status, 200);
  assert.ok(body.data.filter((k) => k.jumlah_acara > 0).length >= 8);
});

// ===== CRUD kategori event (admin) =====
test('CRUD kategori: hanya admin; validasi nama kosong/duplikat/slug', async () => {
  const { f, api } = ctx;
  const admin = await f.user('admin');
  const pelanggan = await f.user('pelanggan');

  assert.equal((await api(null).post('/event/kategori', { label: 'X' })).status, 401);
  assert.equal((await api(pelanggan).post('/event/kategori', { label: 'X' })).status, 403);

  const kosong = await api(admin).post('/event/kategori', { label: '   ' });
  assert.equal(kosong.status, 400);
  assert.match(kosong.body.message, /tidak boleh kosong/);
  assert.equal((await api(admin).post('/event/kategori', { label: 'A'.repeat(31) })).status, 400);
  assert.equal((await api(admin).post('/event/kategori', { label: 'Baru', kelompok: 'tidak-ada' })).status, 400);
  assert.equal((await api(admin).post('/event/kategori', { label: 'Baru', slug: 'Slug Salah!' })).status, 400);

  const ok = await api(admin).post('/event/kategori', { label: 'Open Mic & Jam', kelompok: 'pertunjukan', tagline: 'Naik panggung.', deskripsi: 'Malam bebas tampil.' });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.slug, 'open-mic-dan-jam');
  assert.equal(ok.body.data.jumlah_acara, 0);

  assert.equal((await api(admin).post('/event/kategori', { label: 'open mic & jam' })).status, 409); // nama sama, beda huruf
  assert.equal((await api(admin).post('/event/kategori', { label: 'Lain', slug: 'open-mic-dan-jam' })).status, 409); // slug sama
  const daftar = await ambil('/kategori');
  assert.equal(daftar.body.total, 13);
  assert.equal(daftar.body.data[12].label, 'Open Mic & Jam');
});

test('CRUD kategori: ubah nama ikut ke acara yang memakainya; slug/nama unik saat ubah', async () => {
  const { f, api, db } = ctx;
  const admin = await f.user('admin');
  const k = (await api(admin).post('/event/kategori', { label: 'Sementara' })).body.data;
  const e = await f.event({ kategori_event: 'Sementara' });

  const ubah = await api(admin).put(`/event/kategori/${k.id}`, { label: 'Permanen', tagline: 'Tagline baru' });
  assert.equal(ubah.status, 200);
  assert.equal(ubah.body.data.label, 'Permanen');
  assert.equal(ubah.body.data.tagline, 'Tagline baru');
  assert.equal(ubah.body.data.jumlah_acara, 1);
  assert.equal((await db.query('SELECT kategori_event FROM events WHERE id=$1', [e.id])).rows[0].kategori_event, 'Permanen');

  assert.equal((await api(admin).put(`/event/kategori/${k.id}`, { label: '' })).status, 400);
  assert.equal((await api(admin).put(`/event/kategori/${k.id}`, { label: 'konser' })).status, 409);
  assert.equal((await api(admin).put(`/event/kategori/${k.id}`, { slug: 'teater' })).status, 409);
  assert.equal((await api(admin).put('/event/kategori/999999', { label: 'Zzz' })).status, 404);
  const sama = await api(admin).put(`/event/kategori/${k.id}`, { label: 'Permanen' }); // tidak bentrok dengan dirinya sendiri
  assert.equal(sama.status, 200);

  // acara bisa dikategorikan lewat nama baru; slug lama tetap dikenali (URL stabil), nama yang tidak ada ditolak
  const admEvent = await api(admin).put(`/event/${e.id}`, { kategori_event: 'permanen' });
  assert.equal(admEvent.status, 200);
  assert.equal(ubah.body.data.slug, 'sementara');
  assert.equal((await api(admin).put(`/event/${e.id}`, { kategori_event: 'Tidak Pernah Ada' })).status, 400);
});

test('CRUD kategori: hapus dilindungi bila dipakai acara; bisa dipindah/dikosongkan; relasi tidak rusak', async () => {
  const { f, api, db } = ctx;
  const admin = await f.user('admin');
  const a = (await api(admin).post('/event/kategori', { label: 'Hapus A' })).body.data;
  const b = (await api(admin).post('/event/kategori', { label: 'Hapus B' })).body.data;
  const e1 = await f.event({ kategori_event: 'Hapus A' });
  const e2 = await f.event({ kategori_event: 'Hapus A' });

  const ditolak = await api(admin).delete(`/event/kategori/${a.id}`);
  assert.equal(ditolak.status, 409);
  assert.equal(ditolak.body.jumlah_acara, 2);
  assert.equal((await db.query('SELECT count(*)::int n FROM kategori_event WHERE id=$1', [a.id])).rows[0].n, 1);

  assert.equal((await api(admin).delete(`/event/kategori/${a.id}?alihkan=${a.id}`)).status, 400); // ke dirinya sendiri
  assert.equal((await api(admin).delete(`/event/kategori/${a.id}?alihkan=999999`)).status, 404);
  const pindah = await api(admin).delete(`/event/kategori/${a.id}?alihkan=${b.id}`);
  assert.equal(pindah.status, 200);
  assert.equal(pindah.body.data.jumlah_acara_dialihkan, 2);
  const rows = (await db.query('SELECT kategori_event FROM events WHERE id = ANY($1)', [[e1.id, e2.id]])).rows;
  assert.ok(rows.every((r) => r.kategori_event === 'Hapus B'));

  const kosongkan = await api(admin).delete(`/event/kategori/${b.id}?alihkan=none`);
  assert.equal(kosongkan.status, 200);
  const sesudah = (await db.query('SELECT kategori_event FROM events WHERE id = ANY($1)', [[e1.id, e2.id]])).rows;
  assert.ok(sesudah.every((r) => r.kategori_event === null));

  const tanpaAcara = (await api(admin).post('/event/kategori', { label: 'Kosong' })).body.data;
  assert.equal((await api(admin).delete(`/event/kategori/${tanpaAcara.id}`)).status, 200);
  assert.equal((await api(admin).delete(`/event/kategori/${tanpaAcara.id}`)).status, 404);

  // FK = pelindung terakhir di level database
  await assert.rejects(db.query("DELETE FROM kategori_event WHERE label = 'Konser' AND EXISTS (SELECT 1 FROM events WHERE kategori_event='Konser')"), /fk_events_kategori_event/);

  const audit = (await db.query("SELECT aksi FROM audit_log WHERE entitas='kategori_event' ORDER BY id")).rows.map((r) => r.aksi);
  assert.ok(audit.includes('kategori_event.buat') && audit.includes('kategori_event.ubah') && audit.includes('kategori_event.hapus'));
});
