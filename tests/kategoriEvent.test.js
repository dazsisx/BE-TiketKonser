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

test('database menerima 12 kategori dan menolak yang tidak dikenal', async () => {
  const { LABELS } = require('../utils/kategoriEvent');
  const { db, f } = ctx;
  for (const label of LABELS) await f.event({ kategori_event: label });
  const { rows } = await db.query('SELECT DISTINCT kategori_event FROM events ORDER BY 1');
  assert.equal(rows.length, LABELS.length);
  const e = await f.event();
  await assert.rejects(db.query("UPDATE events SET kategori_event = 'Tidak Ada' WHERE id = $1", [e.id]), /chk_events_kategori_event/);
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
