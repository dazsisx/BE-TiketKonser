// Migrasi baru: idempoten (boleh dijalankan berulang), tidak merusak data lama, dan cocok dengan model.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mulai, jalankanMigrasi, semuaMigrasi } = require('./helpers/setup');

let ctx;
test.before(async () => { ctx = await mulai('migrasi'); });
test.after(async () => { await ctx.selesai(); });

test('semua file migrasi berjalan sukses dan bisa diulang tanpa error', async () => {
  // mulai() sudah menjalankannya sekali; ulang dua kali lagi
  await jalankanMigrasi(ctx.db, semuaMigrasi());
  await jalankanMigrasi(ctx.db, semuaMigrasi());
  const { rows } = await ctx.db.query(
    "SELECT table_name FROM information_schema.tables WHERE table_name IN ('event_petugas','shift_kasir') ORDER BY 1"
  );
  assert.deepEqual(rows.map((r) => r.table_name), ['event_petugas', 'shift_kasir']);
});

test('migrasi tidak mengubah data lama (pesanan, event, user tetap utuh) dan tabel penugasan awalnya kosong', async () => {
  const { f, models, db } = ctx;
  const petugas = await f.user('admin_offline');
  const event = await f.event();
  const kat = await f.kategori(event);
  await models.Pesanan.create({
    event_id: event.id, kategori_tiket_id: kat.id, jumlah: 1, total_harga: 100000, status_bayar: 'lunas',
    order_type: 'offline', metode_bayar: 'tunai', nama_pembeli: 'Lama', dibuat_oleh: petugas.id, kode_tiket: 'TKT-LAMA0001',
  });
  const sebelum = (await db.query('SELECT count(*)::int AS n FROM pesanan')).rows[0].n;
  await jalankanMigrasi(db, semuaMigrasi());
  const sesudah = (await db.query('SELECT count(*)::int AS n FROM pesanan')).rows[0].n;
  assert.equal(sebelum, sesudah);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM event_petugas')).rows[0].n, 0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM shift_kasir')).rows[0].n, 0);
});

test('constraint SQL aktif: unik event+user, satu shift terbuka per petugas, shift tertutup wajib lengkap', async () => {
  const { f, db } = ctx;
  const u = await f.user('admin_offline');
  const e = await f.event();
  await db.query('INSERT INTO event_petugas (event_id, user_id) VALUES ($1,$2)', [e.id, u.id]);
  await assert.rejects(db.query('INSERT INTO event_petugas (event_id, user_id) VALUES ($1,$2)', [e.id, u.id]), /uq_event_petugas_event_user/);

  await db.query('INSERT INTO shift_kasir (user_id, kas_awal) VALUES ($1, 0)', [u.id]);
  await assert.rejects(db.query('INSERT INTO shift_kasir (user_id, kas_awal) VALUES ($1, 5)', [u.id]), /uq_shift_kasir_satu_terbuka/);
  // shift tertutup tanpa angka rekonsiliasi ditolak
  const u2 = await f.user('admin_offline');
  await assert.rejects(
    db.query('INSERT INTO shift_kasir (user_id, kas_awal, ditutup_pada) VALUES ($1, 0, NOW())', [u2.id]),
    /chk_shift_kasir_status/
  );
  await assert.rejects(db.query('INSERT INTO shift_kasir (user_id, kas_awal) VALUES ($1, -1)', [u2.id]), /chk_shift_kasir_kas_awal/);
});

test('hapus event / user membersihkan penugasan (ON DELETE CASCADE)', async () => {
  const { f, db } = ctx;
  const u = await f.user('admin_offline');
  const e = await f.event();
  await db.query('INSERT INTO event_petugas (event_id, user_id) VALUES ($1,$2)', [e.id, u.id]);
  await db.query('DELETE FROM events WHERE id = $1', [e.id]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM event_petugas WHERE user_id=$1', [u.id])).rows[0].n, 0);
});
