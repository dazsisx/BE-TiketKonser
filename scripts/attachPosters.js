/**
 * Pasang poster ASLI ke event secara massal (alternatif dari unggah satu per satu lewat halaman admin).
 *
 * Cara pakai (dari folder BE):
 *   1) node scripts/attachPosters.js --list
 *        -> daftar event beserta id dan status gambarnya (untuk menamai file poster)
 *   2) Taruh file poster di folder  poster-asli/  dengan nama:
 *        12.jpg                      -> dipasang ke event dengan id 12
 *        boyz-ii-men-dewa19.png      -> dicocokkan ke nama event (huruf besar/kecil & tanda baca diabaikan;
 *                                       harus cocok persis, atau hanya SATU event yang namanya memuat teks itu)
 *      Format jpg/jpeg/png/webp/gif, maks 5 MB (sama dengan unggahan admin).
 *   3) node scripts/attachPosters.js              # dry run: hanya menampilkan rencana
 *      node scripts/attachPosters.js --apply      # salin file + isi image_url
 *
 * Alternatif tanpa file: pakai URL gambar (disalin dari halaman Loket dsb.), satu baris per event:
 *      poster-url.txt  ->  12,https://contoh.com/poster-a.jpg
 *      node scripts/attachPosters.js --urls=poster-url.txt --apply
 *   (URL hanya ditautkan, tidak diunduh; bisa rusak bila situs sumber mengubahnya.)
 *
 * Opsi: --dir=folder   --keep-old (jangan hapus poster lama yang sudah tak dipakai)
 * Aman diulang. Tidak menghapus event/tiket/pesanan; poster lama hanya dihapus bila tidak dipakai event lain.
 */
const fs = require('fs');
const path = require('path');
const { Op } = require('sequelize');
const { UPLOAD_ROOT, toPublicPath, removeUploadFile } = require('../utils/uploadPaths');

const EXT = /\.(jpe?g|png|webp|gif)$/i;
const MAX_BYTES = 5 * 1024 * 1024;
const norm = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const wib = (d) => new Date(new Date(d).getTime() + 7 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
const jenisGambar = (url) => (!url ? 'KOSONG' : /^https?:/i.test(url) ? 'URL luar' : /\/(contoh|otomatis)-/.test(url) ? 'poster otomatis' : 'unggahan');

/** Cocokkan satu nama file (tanpa ekstensi) ke event. Mengembalikan { event } atau { error }. */
function matchEvent(base, events) {
  if (/^\d+$/.test(base)) {
    const ev = events.find((e) => e.id === Number(base));
    return ev ? { event: ev } : { error: `tidak ada event dengan id ${base}` };
  }
  const key = norm(base);
  if (!key) return { error: 'nama file kosong' };
  const exact = events.filter((e) => norm(e.nama_event) === key);
  if (exact.length === 1) return { event: exact[0] };
  if (exact.length > 1) return { error: `ambigu: ${exact.length} event bernama sama, pakai id` };
  const part = events.filter((e) => norm(e.nama_event).includes(key));
  if (part.length === 1) return { event: part[0] };
  if (part.length > 1) return { error: `ambigu: cocok ke ${part.length} event (${part.slice(0, 3).map((e) => `#${e.id}`).join(', ')}...), pakai id` };
  return { error: 'tidak cocok dengan nama event mana pun' };
}

/** Susun rencana dari folder poster dan/atau daftar URL. */
function buildPlan({ dir, urlsFile, events }) {
  const plan = []; const skipped = [];
  if (dir && fs.existsSync(dir)) {
    for (const name of fs.readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      if (!fs.statSync(abs).isFile()) continue;
      if (!EXT.test(name)) { skipped.push(`${name}: format tidak didukung (pakai jpg/png/webp/gif)`); continue; }
      const size = fs.statSync(abs).size;
      if (size > MAX_BYTES) { skipped.push(`${name}: ${(size / 1048576).toFixed(1)} MB melebihi batas 5 MB`); continue; }
      const m = matchEvent(name.replace(EXT, ''), events);
      if (m.error) skipped.push(`${name}: ${m.error}`); else plan.push({ type: 'file', src: abs, ext: path.extname(name).toLowerCase(), event: m.event });
    }
  }
  if (urlsFile) {
    for (const [i, line] of fs.readFileSync(urlsFile, 'utf8').split(/\r?\n/).entries()) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const [id, ...rest] = t.split(/[,;\t]/); const url = rest.join(',').trim();
      const ev = events.find((e) => e.id === Number(id));
      if (!ev) skipped.push(`baris ${i + 1}: tidak ada event dengan id ${id}`);
      else if (!/^https?:\/\/\S+$/i.test(url)) skipped.push(`baris ${i + 1}: URL tidak valid`);
      else plan.push({ type: 'url', url, event: ev });
    }
  }
  // satu event hanya boleh menerima satu poster
  const seen = new Map(); const final = [];
  for (const p of plan) {
    if (seen.has(p.event.id)) { skipped.push(`${p.src ? path.basename(p.src) : p.url}: event #${p.event.id} sudah menerima poster lain`); continue; }
    seen.set(p.event.id, true); final.push(p);
  }
  return { plan: final, skipped };
}

async function attachPosters(models, { dir, urlsFile, apply = false, keepOld = false, log = console.log, uploadDir = path.join(UPLOAD_ROOT, 'event') } = {}) {
  const { sequelize, Event } = models;
  const events = await Event.findAll({ attributes: ['id', 'nama_event', 'image_url'], order: [['id', 'ASC']] });
  const { plan, skipped } = buildPlan({ dir, urlsFile, events });

  plan.forEach((p) => log(`${apply ? '+' : '~'} #${p.event.id} ${p.event.nama_event}  <=  ${p.type === 'file' ? path.basename(p.src) : p.url}  (sebelumnya: ${jenisGambar(p.event.image_url)})`));
  skipped.forEach((s) => log(`! Dilewati - ${s}`));
  if (!apply || !plan.length) return { dipasang: apply ? 0 : plan.length, dilewati: skipped.length, dry: !apply };

  // 1) salin file ke folder upload dengan pola nama yang sama seperti multer (tambahan, belum mengubah DB)
  fs.mkdirSync(uploadDir, { recursive: true });
  const copied = [];
  for (const p of plan) {
    if (p.type === 'file') {
      const dest = path.join(uploadDir, `${Date.now()}-${Math.round(Math.random() * 1e9)}${p.ext}`);
      fs.copyFileSync(p.src, dest); copied.push(dest); p.url = toPublicPath(dest);
    }
  }
  // 2) ubah DB dalam satu transaksi; bila gagal, salinan file dibuang lagi
  const t = await sequelize.transaction();
  try {
    for (const p of plan) await Event.update({ image_url: p.url }, { where: { id: p.event.id }, transaction: t });
    await t.commit();
  } catch (error) {
    await t.rollback();
    copied.forEach((f) => fs.rmSync(f, { force: true }));
    throw error;
  }
  // 3) hapus poster lama (file lokal) hanya bila tidak dipakai event lain
  if (!keepOld) {
    for (const old of new Set(plan.map((p) => p.event.image_url).filter(Boolean))) {
      const dipakai = await Event.count({ where: { [Op.or]: [{ image_url: old }, { banner: old }] } });
      if (!dipakai) await removeUploadFile(old);
    }
  }
  return { dipasang: plan.length, dilewati: skipped.length, dry: false };
}

const TYPE_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };

/**
 * Unduh poster yang masih berupa URL situs lain (hotlink) ke folder uploads/event, lalu ganti image_url
 * menjadi path lokal, supaya poster tidak hilang kalau situs sumbernya berubah. Yang gagal diunduh dibiarkan
 * apa adanya. Hanya menyentuh event yang image_url-nya diawali http(s).
 */
async function localizePosters(models, { apply = false, log = console.log, uploadDir = path.join(UPLOAD_ROOT, 'event'), fetchImpl = globalThis.fetch } = {}) {
  const { sequelize, Event } = models;
  const events = await Event.findAll({ attributes: ['id', 'nama_event', 'image_url'], order: [['id', 'ASC']] });
  const targets = events.filter((e) => /^https?:\/\//i.test(e.image_url || ''));
  const hasil = { ok: 0, gagal: 0 };
  const done = [];

  for (const e of targets) {
    if (!apply) { log(`~ #${e.id} ${e.nama_event}  <=  ${e.image_url}`); continue; }
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 20000);
      const res = await fetchImpl(e.image_url, { signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DRStarPosterSync/1.0)', Accept: 'image/*' } });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const ext = TYPE_EXT[type];
      if (!ext) throw new Error(`bukan gambar yang didukung (${type || 'tanpa content-type'})`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BYTES) throw new Error(`${(buf.length / 1048576).toFixed(1)} MB melebihi batas 5 MB`);
      fs.mkdirSync(uploadDir, { recursive: true });
      const dest = path.join(uploadDir, `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
      fs.writeFileSync(dest, buf);
      done.push({ id: e.id, dest, url: toPublicPath(dest) });
      hasil.ok += 1;
      log(`+ #${e.id} ${e.nama_event}  ->  ${path.basename(dest)} (${Math.round(buf.length / 1024)} KB)`);
    } catch (error) {
      hasil.gagal += 1;
      log(`! GAGAL #${e.id} ${e.nama_event}: ${error.name === 'AbortError' ? 'timeout' : error.message}  (dibiarkan sebagai URL luar)`);
    }
  }

  if (apply && done.length) {
    const t = await sequelize.transaction();
    try {
      for (const d of done) await Event.update({ image_url: d.url }, { where: { id: d.id }, transaction: t });
      await t.commit();
    } catch (error) {
      await t.rollback();
      done.forEach((d) => fs.rmSync(d.dest, { force: true }));
      throw error;
    }
  }
  return { kandidat: targets.length, ...hasil };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => (args.find((a) => a.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=') || undefined;
  const apply = args.includes('--apply');
  const models = require('../models');
  try {
    await models.sequelize.authenticate();
    if (args.includes('--list')) {
      const rows = await models.Event.findAll({ attributes: ['id', 'nama_event', 'tanggal', 'image_url'], order: [['id', 'ASC']] });
            console.log('id\ttanggal (WIB)\tgambar\tnama event');
      rows.forEach((e) => console.log(`${e.id}\t${wib(e.tanggal)}\t${jenisGambar(e.image_url)}\t${e.nama_event}`));
      return;
    }

        if (args.includes('--localize')) {
      console.log(apply ? 'MODE APPLY: poster URL luar diunduh ke uploads/event.\n' : 'MODE DRY RUN: belum ada yang diunduh (pakai --apply untuk mengunduh).\n');
      const r = await localizePosters(models, { apply });
      console.log(`\nRingkasan: ${r.kandidat} event bergambar URL luar${apply ? `, berhasil diunduh ${r.ok}, gagal ${r.gagal}` : ' (dry run)'}.`);
      return;
    }
    
    const dir = path.resolve(opt('dir') || 'poster-asli');
    const urlsFile = opt('urls') ? path.resolve(opt('urls')) : undefined;
    if (!urlsFile && !fs.existsSync(dir)) { console.error(`Folder "${dir}" tidak ada. Buat folder itu lalu isi dengan file poster (lihat petunjuk di atas script).`); process.exitCode = 1; return; }
    console.log(apply ? 'MODE APPLY: poster dipasang ke event.\n' : 'MODE DRY RUN: belum ada yang diubah (pakai --apply untuk memasang).\n');
    const r = await attachPosters(models, { dir, urlsFile, apply, keepOld: args.includes('--keep-old') });
    console.log(`\nRingkasan: ${r.dry ? 'akan dipasang' : 'dipasang'} ${r.dipasang}, dilewati ${r.dilewati}.`);
  } catch (error) {
    console.error('Gagal, tidak ada perubahan database yang disimpan:', error.message);
    process.exitCode = 1;
  } finally {
    await models.sequelize.close();
  }
}

if (require.main === module) main();
module.exports = { attachPosters, localizePosters, matchEvent, buildPlan };