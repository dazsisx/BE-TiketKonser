// Batas percobaan login + catatan audit login staf. Limit kecil lewat env agar tes cepat.
process.env.LOGIN_MAX_GAGAL_AKUN = '3';
process.env.LOGIN_MAX_GAGAL_IP = '9';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mulai } = require('./helpers/setup');

let ctx, admin, pelanggan, petugas;
const login = (email, password) => ctx.api(null).post('/auth/login', { email, password });

test.before(async () => {
  ctx = await mulai('login');
  admin = await ctx.f.user('admin', 'Admin Login');
  petugas = await ctx.f.user('admin_offline', 'Petugas Login');
  pelanggan = await ctx.f.user('pelanggan', 'Pelanggan Login');
});
test.after(async () => { await ctx.selesai(); });

test('validasi: email/password bukan teks atau kosong → 400, bukan 500', async () => {
  assert.equal((await ctx.api(null).post('/auth/login', { email: { a: 1 }, password: 'x' })).status, 400);
  assert.equal((await ctx.api(null).post('/auth/login', {})).status, 400);
});

test('login berhasil tidak dihitung: 10x login benar pada akun yang sama tetap lolos', async () => {
  for (let i = 0; i < 10; i += 1) assert.equal((await login(pelanggan.email, 'rahasia123')).status, 200);
});

test('per akun: 3 gagal → percobaan ke-4 diblokir 429 (walau password benar), akun lain tidak terpengaruh', async () => {
  for (let i = 0; i < 3; i += 1) assert.equal((await login(admin.email, 'salah-salah')).status, 401);
  const blok = await login(admin.email, 'rahasia123');
  assert.equal(blok.status, 429);
  assert.match(blok.body.message, /Terlalu banyak percobaan login/);
  assert.ok(blok.headers.get('retry-after') || blok.headers.get('ratelimit-reset'));
  // huruf besar/kecil email dianggap akun yang sama
  assert.equal((await login(admin.email.toUpperCase(), 'rahasia123')).status, 429);
  // akun lain masih bisa login
  assert.equal((await login(petugas.email, 'rahasia123')).status, 200);
});

test('per IP: kegagalan di banyak akun berbeda akhirnya memblokir IP (termasuk login benar)', async () => {
  // Hitungan kegagalan IP sejauh ini: 2 (validasi) + 3 (salah) + 2 (diblokir 429) = 7; batas 9.
  for (let i = 0; i < 2; i += 1) assert.equal((await login(`tidak-ada-${i}@tes.local`, 'salah-salah')).status, 401);
  assert.equal((await login(pelanggan.email, 'rahasia123')).status, 429);
});

test('audit login: staf (berhasil/gagal) tercatat dengan IP, pelanggan tidak', async () => {
  const log = await ctx.models.AuditLog.findAll({ order: [['id', 'ASC']] });
  const aksi = (a, uid) => log.filter((x) => x.aksi === a && x.user_id === uid).length;
  assert.equal(aksi('auth.login_gagal', admin.id), 3);
  assert.equal(aksi('auth.login', petugas.id), 1);
  assert.equal(log.filter((x) => x.user_id === pelanggan.id).length, 0);
  const sampel = log.find((x) => x.aksi === 'auth.login_gagal');
  assert.ok(sampel.ip);
  assert.equal(sampel.user_role, 'admin');
  assert.ok(!JSON.stringify(log.map((x) => x.toJSON())).includes('salah-salah'));
});
