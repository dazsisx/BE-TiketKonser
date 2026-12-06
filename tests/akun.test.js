// Manajemen akun oleh admin: buat/ubah/nonaktifkan/reset petugas, daftar akun, dan efeknya pada login & token.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mulai } = require('./helpers/setup');

let ctx, admin, pelanggan, petugas;
const tunggu = (ms) => new Promise((r) => setTimeout(r, ms));
const login = (email, password) => ctx.api(null).post('/auth/login', { email, password });

test.before(async () => {
  ctx = await mulai('akun');
  admin = await ctx.f.user('admin', 'Admin Utama');
  pelanggan = await ctx.f.user('pelanggan', 'Pelanggan Satu');
  petugas = await ctx.f.user('admin_offline', 'Petugas Awal');
});
test.after(async () => { await ctx.selesai(); });

test('hanya admin yang boleh: tanpa login 401, pelanggan & petugas 403', async () => {
  assert.equal((await ctx.api(null).get('/admin/akun')).status, 401);
  assert.equal((await ctx.api(pelanggan).get('/admin/akun')).status, 403);
  assert.equal((await ctx.api(petugas).get('/admin/akun')).status, 403);
  assert.equal((await ctx.api(petugas).post('/admin/akun', { nama: 'X', email: 'x@y.id' })).status, 403);
  assert.equal((await ctx.api(admin).get('/admin/akun')).status, 200);
});

test('buat petugas: password sementara ditampilkan sekali, bisa login, role admin_offline, audit tanpa password', async () => {
  const a = ctx.api(admin);
  const r = await a.post('/admin/akun', { nama: 'Budi Kasir', email: 'Budi.Kasir@Tes.ID', no_telepon: '0812-3456-7890' });
  assert.equal(r.status, 201, r.teks);
  assert.equal(r.body.data.role, 'admin_offline');
  assert.equal(r.body.data.email, 'budi.kasir@tes.id');
  assert.equal(r.body.data.aktif, true);
  assert.equal(typeof r.body.password_sementara, 'string');
  assert.ok(r.body.password_sementara.length >= 12);
  assert.equal(r.body.data.password, undefined);

  // login (huruf besar/kecil email tidak dibedakan)
  const l = await login('BUDI.KASIR@tes.id', r.body.password_sementara);
  assert.equal(l.status, 200, l.teks);
  assert.equal(l.body.data.role, 'admin_offline');

  // password hash di database, bukan teks asli
  const row = await ctx.models.User.findByPk(r.body.data.id);
  assert.notEqual(row.password, r.body.password_sementara);
  assert.ok(row.terakhir_login_pada);

  const audit = await ctx.models.AuditLog.findOne({ where: { aksi: 'akun.buat', entitas_id: r.body.data.id } });
  assert.ok(audit);
  assert.equal(audit.user_id, admin.id);
  assert.equal(audit.user_nama, 'Admin Utama');
  assert.ok(!JSON.stringify(audit.toJSON()).includes(r.body.password_sementara));
});

test('buat petugas: password sendiri divalidasi, email ganda (beda huruf) 409, input buruk 400, tidak bisa membuat admin', async () => {
  const a = ctx.api(admin);
  assert.equal((await a.post('/admin/akun', { nama: 'A', email: 'a@b.id' })).status, 400); // nama pendek
  assert.equal((await a.post('/admin/akun', { nama: 'Ani', email: 'bukan-email' })).status, 400);
  assert.equal((await a.post('/admin/akun', { nama: 'Ani', email: 'ani@tes.id', password: 'pendek1' })).status, 400);
  assert.equal((await a.post('/admin/akun', { nama: 'Ani', email: 'ani@tes.id', password: 'hurufsajaaa' })).status, 400);
  assert.equal((await a.post('/admin/akun', { nama: 'Ani', email: 'ani@tes.id', no_telepon: 'abc' })).status, 400);

  const ok = await a.post('/admin/akun', { nama: 'Ani', email: 'ani@tes.id', password: 'Rahasia123' });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.password_sementara, undefined); // password dari admin tidak dikembalikan
  assert.equal((await login('ani@tes.id', 'Rahasia123')).status, 200);
  assert.equal((await a.post('/admin/akun', { nama: 'Ani Dua', email: 'ANI@tes.id' })).status, 409);
  // role di body diabaikan: selalu petugas
  const coba = await a.post('/admin/akun', { nama: 'Cari Admin', email: 'cari@tes.id', role: 'admin' });
  assert.equal(coba.body.data.role, 'admin_offline');
});

test('register publik tetap hanya membuat pelanggan', async () => {
  const r = await ctx.api(null).post('/auth/register', { nama: 'Orang Luar', email: 'luar@tes.id', password: 'rahasia123', role: 'admin' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.role, 'pelanggan');
});

test('daftar akun: filter role/status/pencarian, paging, ringkasan, tanpa password', async () => {
  const a = ctx.api(admin);
  const semua = await a.get('/admin/akun');
  assert.equal(semua.status, 200);
  assert.ok(semua.body.total >= 6);
  assert.ok(semua.body.data.every((u) => u.password === undefined));
  assert.equal(semua.body.ringkasan.admin, 1);

  const ptg = await a.get('/admin/akun?role=petugas');
  assert.ok(ptg.body.data.length >= 3 && ptg.body.data.every((u) => u.role === 'admin_offline'));
  const cari = await a.get('/admin/akun?q=budi');
  assert.equal(cari.body.data.length, 1);
  assert.equal(cari.body.data[0].nama, 'Budi Kasir');
  assert.equal((await a.get('/admin/akun?role=pelanggan')).body.data.some((u) => u.role !== 'pelanggan'), false);
  const hal = await a.get('/admin/akun?limit=2&page=2');
  assert.equal(hal.body.data.length, 2);
  assert.equal(hal.body.page, 2);
  assert.equal((await a.get('/admin/akun?role=ngawur')).status, 400);
  assert.equal((await a.get('/admin/akun?status=ngawur')).status, 400);
  assert.equal((await a.get('/admin/akun/999999')).status, 404);
  assert.equal((await a.get('/admin/akun/abc')).status, 404);
});

test('daftar akun: statistik petugas yang punya transaksi loket, penugasan, dan shift terbuka; pelanggan yang punya pesanan', async () => {
  const a = ctx.api(admin);
  const p = await ctx.f.user('admin_offline', 'Petugas Statistik');
  const ev = await ctx.f.event();
  const kat = await ctx.f.kategori(ev, { harga: 50000, kuota: 100 });
  assert.equal((await a.post(`/offline/event/${ev.id}/petugas`, { user_id: p.id })).status, 201);
  const shift = await ctx.klien(p).post('/shift/buka', { kas_awal: 0 });
  assert.equal(shift.status, 201, shift.teks);
  for (let i = 0; i < 2; i += 1) {
    const j = await ctx.klien(p).post('/pesanan', { event_id: ev.id, kategori_tiket_id: kat.id, jumlah: 1, nama_pembeli: 'Budi', metode_bayar: 'tunai' });
    assert.equal(j.status, 201, j.teks);
  }
  // Di Supabase kolom FK bisa bertipe BIGINT (pg mengembalikannya sebagai teks); statistik harus tetap benar.
  await ctx.db.query('ALTER TABLE pesanan ALTER COLUMN dibuat_oleh TYPE BIGINT');
  await ctx.db.query('ALTER TABLE pesanan ALTER COLUMN user_id TYPE BIGINT');
  await ctx.db.query('ALTER TABLE shift_kasir ALTER COLUMN user_id TYPE BIGINT');
  await ctx.db.query('ALTER TABLE event_petugas ALTER COLUMN user_id TYPE BIGINT');
  const r = await a.get('/admin/akun?role=petugas&q=Statistik');
  assert.equal(r.status, 200, r.teks);
  const baris = r.body.data[0];
  assert.equal(baris.jumlah_transaksi_offline, 2);
  assert.equal(baris.jumlah_event_ditugaskan, 1);
  assert.equal(baris.shift_terbuka_id, shift.body.data.id);

  const ps = await ctx.models.Pesanan.create({ user_id: pelanggan.id, event_id: ev.id, kategori_tiket_id: kat.id, jumlah: 2, total_harga: 100000, status_bayar: 'lunas', order_type: 'online' });
  const rp = await a.get('/admin/akun?role=pelanggan&q=Pelanggan Satu');
  assert.equal(rp.status, 200, rp.teks);
  assert.equal(rp.body.data[0].jumlah_pesanan >= 1, true);
  assert.ok(rp.body.data[0].total_belanja >= 100000);
  await ps.destroy();
});

test('ubah petugas: nama/telepon/email; email ganda 409; hanya petugas; ganti email mencabut sesi', async () => {
  const a = ctx.api(admin);
  const p = await ctx.f.user('admin_offline', 'Petugas Ubah');
  const tokenLama = ctx.token(p);
  assert.equal((await ctx.api(p).get('/auth/profile')).status, 200);

  const r = await a.patch(`/admin/akun/${p.id}`, { nama: 'Petugas Baru', no_telepon: '08123456789' });
  assert.equal(r.status, 200, r.teks);
  assert.equal(r.body.data.nama, 'Petugas Baru');
  assert.equal((await a.patch(`/admin/akun/${p.id}`, { email: 'budi.kasir@tes.id' })).status, 409);
  assert.equal((await a.patch(`/admin/akun/${p.id}`, { nama: 'x' })).status, 400);
  assert.equal((await a.patch(`/admin/akun/${pelanggan.id}`, { nama: 'Hack' })).status, 400);
  assert.equal((await a.patch(`/admin/akun/${admin.id}`, { nama: 'Hack' })).status, 400);

  await tunggu(1100);
  assert.equal((await a.patch(`/admin/akun/${p.id}`, { email: 'baru.email@tes.id' })).status, 200);
  const dipakai = await realGet(tokenLama);
  assert.equal(dipakai.status, 401);
  const audit = await ctx.models.AuditLog.findAll({ where: { aksi: 'akun.ubah', entitas_id: p.id }, order: [['id', 'ASC']] });
  assert.equal(audit.length, 2);
  assert.deepEqual(audit[1].sebelum, { email: p.email });
});

const realGet = (tokenStr) =>
  fetch(`${ctx.root}/auth/profile`, { headers: { Authorization: `Bearer ${tokenStr}` } }).then(async (res) => ({ status: res.status, body: await res.json() }));

test('nonaktifkan: alasan wajib, tidak bisa diri sendiri/admin/ganda, shift terbuka menahan; efek: login 403 + token lama ditolak; aktifkan lagi', async () => {
  const a = ctx.api(admin);
  const p = await ctx.f.user('admin_offline', 'Petugas Nonaktif');
  const tokenLama = ctx.token(p);
  await p.update({ password: 'Rahasia123' }); // set password yang diketahui (hook meng-hash)

  assert.equal((await a.post(`/admin/akun/${p.id}/nonaktifkan`, {})).status, 400); // alasan wajib
  assert.equal((await a.post(`/admin/akun/${admin.id}/nonaktifkan`, { alasan: 'coba diri sendiri' })).status, 400);
  const adm2 = await ctx.f.user('admin', 'Admin Dua');
  assert.equal((await a.post(`/admin/akun/${adm2.id}/nonaktifkan`, { alasan: 'coba admin lain' })).status, 400);

  // shift terbuka menahan
  const sh = await ctx.models.ShiftKasir.create({ user_id: p.id, kas_awal: 0 });
  const tahan = await a.post(`/admin/akun/${p.id}/nonaktifkan`, { alasan: 'resign' });
  assert.equal(tahan.status, 409);
  assert.match(tahan.body.message, /shift/i);
  await ctx.db.query("UPDATE shift_kasir SET ditutup_pada = NOW(), kas_tunai_sistem = 0, kas_tunai_hitung = 0, selisih = 0 WHERE id = $1", [sh.id]);

  await tunggu(1100);
  const ok = await a.post(`/admin/akun/${p.id}/nonaktifkan`, { alasan: 'resign' });
  assert.equal(ok.status, 200, ok.teks);
  assert.equal(ok.body.data.aktif, false);
  assert.equal((await a.post(`/admin/akun/${p.id}/nonaktifkan`, { alasan: 'lagi' })).status, 409);

  // login: password benar tetap ditolak 403; password salah 401 (tidak membocorkan status akun)
  assert.equal((await login(p.email, 'Rahasia123')).status, 403);
  assert.equal((await login(p.email, 'salahsalah1')).status, 401);
  // token lama ditolak di endpoint apa pun
  assert.equal((await realGet(tokenLama)).status, 403);
  assert.equal((await ctx.api(p).get('/offline/dashboard')).status, 403);

  // tidak muncul sebagai pilihan penugasan, dan tidak bisa ditugaskan
  const pil = await a.get('/offline/petugas');
  assert.ok(!pil.body.data.some((u) => u.id === p.id));
  const ev = await ctx.f.event();
  assert.equal((await a.post(`/offline/event/${ev.id}/petugas`, { user_id: p.id })).status, 400);

  await tunggu(1100);
  assert.equal((await a.post(`/admin/akun/${p.id}/aktifkan`)).status, 200);
  assert.equal((await a.post(`/admin/akun/${p.id}/aktifkan`)).status, 409);
  const l = await login(p.email, 'Rahasia123');
  assert.equal(l.status, 200);
  assert.equal((await realGet(l.body.data.token)).status, 200);

  const log = await ctx.models.AuditLog.findAll({ where: { entitas_id: p.id, aksi: ['akun.nonaktifkan', 'akun.aktifkan'] }, order: [['id', 'ASC']] });
  assert.deepEqual(log.map((x) => x.aksi), ['akun.nonaktifkan', 'akun.aktifkan']);
  assert.match(log[0].ringkasan, /resign/);
});

test('reset password petugas: sementara/diberikan, password lama & sesi lama mati, pelanggan/admin ditolak', async () => {
  const a = ctx.api(admin);
  const p = await ctx.f.user('admin_offline', 'Petugas Reset');
  await p.update({ password: 'PasswordLama1' });
  const tokenLama = ctx.token(p);

  assert.equal((await a.post(`/admin/akun/${pelanggan.id}/reset-password`)).status, 400);
  assert.equal((await a.post(`/admin/akun/${admin.id}/reset-password`)).status, 400);
  assert.equal((await a.post(`/admin/akun/${p.id}/reset-password`, { password: 'lemah' })).status, 400);

  await tunggu(1100);
  const r = await a.post(`/admin/akun/${p.id}/reset-password`);
  assert.equal(r.status, 200, r.teks);
  const baru = r.body.password_sementara;
  assert.ok(baru && baru.length >= 12);
  assert.equal((await login(p.email, 'PasswordLama1')).status, 401);
  assert.equal((await realGet(tokenLama)).status, 401);
  await tunggu(1100);
  const l = await login(p.email, baru);
  assert.equal(l.status, 200);
  assert.equal((await realGet(l.body.data.token)).status, 200);

  const diberi = await a.post(`/admin/akun/${p.id}/reset-password`, { password: 'Pilihan12345' });
  assert.equal(diberi.body.password_sementara, undefined);
  await tunggu(1100);
  assert.equal((await login(p.email, 'Pilihan12345')).status, 200);
  const audit = await ctx.models.AuditLog.findAll({ where: { aksi: 'akun.reset_password', entitas_id: p.id } });
  assert.equal(audit.length, 2);
  assert.ok(!JSON.stringify(audit.map((x) => x.toJSON())).includes(baru));
});
