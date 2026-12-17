// Akses master kategori event di database + pengisian awal dari daftar bawaan (utils/kategoriEvent.js).
const { KategoriEvent } = require('../models');
const { KATEGORI_EVENT } = require('../utils/kategoriEvent');

/** Terima slug ("musik-live") atau label ("Musik Live"); kembalikan label baku di database atau null. */
async function resolveKategoriEvent(value, opsi = {}) {
  if (value === undefined || value === null) return null;
  const v = String(value).trim().toLowerCase();
  if (!v) return null;
  const semua = await KategoriEvent.findAll({ attributes: ['slug', 'label'], transaction: opsi.transaction });
  const hit = semua.find((k) => k.slug === v || k.label.toLowerCase() === v);
  return hit ? hit.label : null;
}

/**
 * Isi tabel dengan 12 kategori bawaan HANYA bila tabel masih kosong (mis. tabel baru dibuat sync() sebelum migrasi
 * dijalankan). Tidak pernah menambah kembali kategori yang sudah dihapus admin.
 */
async function pastikanKategoriAwal() {
  if ((await KategoriEvent.count()) > 0) return 0;
  await KategoriEvent.bulkCreate(KATEGORI_EVENT.map((k, i) => ({ ...k, urutan: i + 1 })), { ignoreDuplicates: true });
  return KATEGORI_EVENT.length;
}

const urutanBerikut = async (transaction) => ((await KategoriEvent.max('urutan', { transaction })) || 0) + 1;

module.exports = { resolveKategoriEvent, pastikanKategoriAwal, urutanBerikut };
