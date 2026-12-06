// Pengecekan skema saat server start: migrasi admin utama wajib sudah dijalankan.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mulai } = require('./helpers/setup');
const { cariSkemaKurang, pastikanSkema, MIGRASI } = require('../utils/cekSkema');

let ctx;
test.before(async () => { ctx = await mulai('skema'); });
test.after(async () => { await ctx.selesai(); });

test('skema lengkap (model + migrasi) lolos pengecekan', async () => {
  assert.deepEqual(await cariSkemaKurang(ctx.sequelize), []);
  await pastikanSkema(ctx.sequelize);
});

test('kolom/tabel yang belum ada terdeteksi dan pesannya menunjuk file migrasi yang benar', async () => {
  await ctx.db.query('ALTER TABLE users DROP COLUMN aktif');
  await ctx.db.query('ALTER TABLE pesanan DROP COLUMN refund_status');
  const kurang = await cariSkemaKurang(ctx.sequelize);
  assert.deepEqual(kurang.sort(), ['pesanan.refund_status', 'users.aktif']);
  await assert.rejects(pastikanSkema(ctx.sequelize), (e) => e.message.includes(MIGRASI) && e.message.includes('users.aktif'));

  // menjalankan migrasi memperbaikinya
  const { jalankanMigrasi } = require('./helpers/setup');
  await jalankanMigrasi(ctx.db, [MIGRASI]);
  await pastikanSkema(ctx.sequelize);

  await ctx.db.query('DROP TABLE audit_log');
  assert.ok((await cariSkemaKurang(ctx.sequelize)).includes('audit_log.id'));
});
