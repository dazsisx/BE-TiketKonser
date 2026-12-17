/**
 * Pindahkan file upload lama (folder be/uploads, path DB seperti "/uploads/event/172xxx.jpg") ke Supabase Storage,
 * lalu ganti nilai di database dengan URL publik bucket. Mencakup events.image_url, events.banner, artis.foto,
 * pesanan.bukti_bayar. Aman diulang (nilai yang sudah berupa https:// dilewati). File lokal TIDAK dihapus.
 *
 * Cara pakai (dari folder BE, .env berisi SUPABASE_URL + SUPABASE_SECRET_KEY):
 *   node scripts/migrateUploadsToSupabase.js            # dry run: hanya menampilkan rencana
 *   node scripts/migrateUploadsToSupabase.js --apply    # unggah + ubah database
 * Baris yang file lokalnya tidak ada dilaporkan dan dibiarkan apa adanya (unggah ulang poster itu lewat halaman admin).
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { resolveUploadFile } = require('../utils/uploadPaths');
const { uploadBuffer } = require('../utils/supabaseStorage');

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp' };
const TARGETS = [
  ['Event', 'image_url', 'event'],
  ['Event', 'banner', 'event'],
  ['Artis', 'foto', 'artis'],
  ['Pesanan', 'bukti_bayar', 'bukti_bayar'],
];

async function migrateUploads(models, { apply = false, log = console.log } = {}) {
  const hasil = { dipindah: 0, hilang: 0, dilewati: 0 };
  const cache = new Map(); // path lama -> URL baru (file yang dipakai banyak baris diunggah sekali)

  for (const [modelName, column, folder] of TARGETS) {
    const Model = models[modelName];
    const rows = await Model.findAll({ attributes: ['id', column], raw: true });
    for (const row of rows) {
      const stored = row[column];
      const abs = resolveUploadFile(stored);
      if (!abs) { if (stored) hasil.dilewati++; continue; }
      if (!fs.existsSync(abs)) { hasil.hilang++; log(`! ${modelName}#${row.id}.${column}: file tidak ada di disk (${stored})`); continue; }
      if (!apply) { hasil.dipindah++; log(`~ ${modelName}#${row.id}.${column}: ${stored}`); continue; }

      let url = cache.get(abs);
      if (!url) {
        const ext = path.extname(abs).toLowerCase();
        url = await uploadBuffer(folder, { originalname: path.basename(abs), mimetype: MIME[ext] || 'application/octet-stream', buffer: fs.readFileSync(abs) });
        cache.set(abs, url);
      }
      await Model.update({ [column]: url }, { where: { id: row.id }, hooks: false });
      hasil.dipindah++;
      log(`+ ${modelName}#${row.id}.${column}: ${stored} -> ${url}`);
    }
  }
  return hasil;
}

async function main() {
  const models = require('../models');
  const apply = process.argv.includes('--apply');
  try {
    console.log(apply ? 'MODE APPLY: mengunggah ke Supabase Storage.\n' : 'MODE DRY RUN: belum ada yang diubah (pakai --apply).\n');
    const r = await migrateUploads(models, { apply });
    console.log(`\nRingkasan: ${apply ? 'dipindah' : 'akan dipindah'} ${r.dipindah}, file hilang ${r.hilang}, dilewati (sudah URL/kosong) ${r.dilewati}.`);
  } catch (error) {
    console.error('Gagal:', error.message);
    process.exitCode = 1;
  } finally {
    await models.sequelize.close();
  }
}

if (require.main === module) main();
module.exports = { migrateUploads };
