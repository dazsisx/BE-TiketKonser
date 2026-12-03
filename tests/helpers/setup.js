// Harness tes integrasi: database PostgreSQL SEMENTARA di mesin lokal (tidak pernah menyentuh .env / Supabase),
// skema dibuat dari model lalu SEMUA file migrations/*.sql dijalankan, fetch Midtrans/Resend di-mock,
// dan router /api/offline dijalankan di server Express pada port acak.
//
// Env (opsional): TEST_DB_HOST (default 127.0.0.1), TEST_DB_PORT (5432), TEST_DB_USER (postgres), TEST_DB_PASSWORD.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { Client } = require('pg');

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'migrations');

const cfg = () => ({
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 5432),
  user: process.env.TEST_DB_USER || 'postgres',
  password: process.env.TEST_DB_PASSWORD || '',
});

const jalankanMigrasi = async (client, files) => {
  for (const f of files) await client.query(fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
};
const semuaMigrasi = () => fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();

/**
 * Buat database sementara + muat aplikasi. Mengembalikan konteks tes.
 * opts.petaMigrasi: false = lewati penjalanan migrasi (pakai tabel hasil sync saja).
 */
async function mulai(label, opts = {}) {
  const c = cfg();
  if (!['127.0.0.1', 'localhost', '::1'].includes(c.host)) {
    throw new Error(`Tes menolak berjalan pada host non-lokal (${c.host}). Tes ini menghapus data.`);
  }
  const dbName = `tiket_test_${label}_${process.pid}_${Date.now() % 100000}`;
  const admin = new Client({ ...c, database: 'postgres' });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);

  // Env HARUS diset sebelum require('../../models'): dotenv tidak menimpa variabel yang sudah ada.
  Object.assign(process.env, {
    DB_NAME: dbName, DB_USER: c.user, DB_PASSWORD: c.password || 'x', DB_HOST: c.host, DB_PORT: String(c.port),
    DB_SSL: 'false', JWT_SECRET: 'test-jwt-secret', QR_SECRET: 'q'.repeat(40),
    MIDTRANS_SERVER_KEY: 'SB-Mid-server-test', FRONTEND_URL: 'http://localhost:3000',
    RESEND_API_KEY: 're_test_key', NODE_ENV: 'test',
  });
  delete process.env.OFFLINE_EVENT_TANPA_PETUGAS;
  delete process.env.OFFLINE_WAJIB_SHIFT;

  const models = require('../../models');
  // 1) skema dasar dari model, 2) hapus tabel baru supaya migrasi SQL-lah yang membuatnya, 3) jalankan SEMUA migrasi.
  await models.sequelize.sync({ force: true });
  const db = new Client({ ...c, database: dbName });
  await db.connect();
  await db.query('DROP TABLE IF EXISTS event_petugas, shift_kasir CASCADE');
  if (opts.petaMigrasi !== false) await jalankanMigrasi(db, semuaMigrasi());

  const jwt = require('jsonwebtoken');
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/offline', require('../../routes/offlineRoutes'));
  app.use((err, req, res, next) => res.status(err.status || 500).json({ success: false, message: err.message })); // eslint-disable-line no-unused-vars
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/offline`;

  // ---- mock fetch (Midtrans + Resend); permintaan ke server tes sendiri diteruskan ----
  const realFetch = global.fetch;
  const mock = { panggilan: [], status: {}, snapGagal: false, emailGagal: false, emailTerkirim: [] };
  global.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('http://127.0.0.1')) return realFetch(url, init);
    mock.panggilan.push({ url: u, method: init.method || 'GET', body: init.body });
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (u.includes('/snap/v1/transactions')) {
      if (mock.snapGagal) return json(500, { error_messages: ['gagal'] });
      const b = JSON.parse(init.body);
      return json(201, { token: 'tok', redirect_url: `https://app.sandbox.midtrans.com/snap/v4/redirection/${b.transaction_details.order_id}` });
    }
    if (u.includes('/v2/') && u.endsWith('/status')) {
      const orderId = decodeURIComponent(u.split('/v2/')[1].replace('/status', ''));
      const s = mock.status[orderId];
      return s ? json(200, { status_code: '200', ...s }) : json(404, { status_code: '404' });
    }
    if (u.includes('/v2/') && u.endsWith('/cancel')) return json(200, { status_code: '200' });
    if (u.includes('api.resend.com')) {
      if (mock.emailGagal) return json(500, { name: 'application_error', message: 'gagal', statusCode: 500 });
      mock.emailTerkirim.push(JSON.parse(init.body));
      return json(200, { id: 'email-test' });
    }
    throw new Error(`fetch tidak di-mock: ${u}`);
  };

  const token = (user) => jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const klien = (user) => {
    const panggil = async (method, p, body, headers = {}) => {
      const res = await realFetch(`${base}${p}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${token(user)}` } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      // Buffer.toString tidak membuang BOM (res.text() membuangnya), supaya ekspor CSV bisa diperiksa apa adanya.
      const teks = Buffer.from(await res.arrayBuffer()).toString('utf8');
      let json = null;
      try { json = JSON.parse(teks); } catch { /* bukan JSON (mis. CSV) */ }
      return { status: res.status, body: json, teks, headers: res.headers };
    };
    return {
      get: (p, h) => panggil('GET', p, undefined, h),
      post: (p, b, h) => panggil('POST', p, b ?? {}, h),
      delete: (p) => panggil('DELETE', p),
    };
  };

  // ---- fabrik data ----
  let n = 0;
  const { User, Artis, Event, KategoriTiket } = models;
  const f = {
    async user(role, nama) {
      n += 1;
      return User.create({ nama: nama || `${role}-${n}`, email: `${role}${n}@tes.local`, password: 'rahasia123', role });
    },
    async event(over = {}) {
      n += 1;
      const artis = await Artis.create({ nama: `Artis ${n}` });
      return Event.create({
        nama_event: `Event ${n}`, tanggal: new Date(Date.now() + 3 * 86400000), lokasi: 'Venue', artist_id: artis.id,
        status: 'aktif', ...over,
      });
    },
    kategori: (event, over = {}) =>
      KategoriTiket.create({ event_id: event.id, nama_kelas: `Kelas ${++n}`, harga: 100000, kuota: 100, ...over }),
  };

  const selesai = async () => {
    global.fetch = realFetch;
    await new Promise((r) => server.close(r));
    await models.sequelize.close();
    await db.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.end();
  };

  return { models, sequelize: models.sequelize, db, klien, token, f, mock, selesai, base, dbName };
}

module.exports = { mulai, jalankanMigrasi, semuaMigrasi, cfg };
