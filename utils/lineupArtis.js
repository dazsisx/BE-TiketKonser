const { fn, col, where } = require('sequelize');
const { Artis } = require('../models');

class LineupError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'LineupError';
    this.status = status;
  }
}

/**
 * Baca daftar artis dari request body.
 *
 * Format baru  : `artis` = array (atau JSON string dari FormData) berisi item berurutan,
 *                tiap item boleh berupa:
 *                  - angka / {id}            -> artis yang sudah ada
 *                  - {nama, genre?, bio?}    -> cari berdasarkan nama (tanpa beda huruf besar/kecil),
 *                                               kalau belum ada dibuat otomatis
 * Format lama  : `artis_ids` (array id) atau `artis_id` / `artist_id` tunggal.
 *
 * Mengembalikan { provided, items }. `provided` false berarti request tidak menyebut artis sama sekali
 * (pada update berarti lineup tidak diubah).
 */
function parseLineupInput(body) {
  const { artis, artis_ids, artis_id, artist_id } = body;

  const toArray = (raw, label) => {
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string') {
      if (raw.trim() === '') return [];
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        throw new LineupError(`Format ${label} tidak valid.`);
      }
    }
    throw new LineupError(`Format ${label} tidak valid.`);
  };

  if (artis !== undefined) return { provided: true, items: toArray(artis, 'artis') };
  if (artis_ids !== undefined) return { provided: true, items: toArray(artis_ids, 'artis_ids') };

  const single = artis_id ?? artist_id;
  if (single !== undefined) {
    const id = Number(single);
    return { provided: true, items: Number.isInteger(id) && id > 0 ? [id] : [] };
  }
  return { provided: false, items: [] };
}

const bersih = (value, max) => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text ? text.slice(0, max) : null;
};

/**
 * Ubah item lineup menjadi daftar id artis (urutan dipertahankan, duplikat dibuang).
 * Harus dipanggil di dalam transaksi supaya artis baru ikut batal bila penyimpanan event gagal.
 * `dibuat` diisi nama artis yang baru dibuat (untuk audit log).
 */
async function resolveLineupIds(items, transaction, dibuat = []) {
  const ids = [];
  const seen = new Set();
  const namaDiproses = new Map(); // nama kecil -> id (antisipasi nama sama dua kali dalam satu request)

  const push = (id) => {
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };

  for (const item of items) {
    const isObject = item !== null && typeof item === 'object';
    const rawId = isObject ? item.id : item;

    if (rawId !== undefined && rawId !== null && rawId !== '') {
      const id = Number(rawId);
      if (!Number.isInteger(id) || id <= 0) throw new LineupError('Id artis tidak valid.');
      const ada = await Artis.findByPk(id, { transaction, attributes: ['id'] });
      if (!ada) throw new LineupError('Satu atau lebih artis tidak ditemukan.', 404);
      push(id);
      continue;
    }

    const nama = isObject ? bersih(item.nama, 100) : null;
    if (!nama) throw new LineupError('Nama artis tidak boleh kosong.');

    const kunci = nama.toLowerCase();
    if (namaDiproses.has(kunci)) {
      push(namaDiproses.get(kunci));
      continue;
    }

    let artis = await Artis.findOne({
      where: where(fn('lower', col('nama')), kunci),
      transaction,
    });
    if (!artis) {
      artis = await Artis.create(
        { nama, genre: bersih(item.genre, 100), bio: bersih(item.bio, 5000) },
        { transaction }
      );
      dibuat.push(artis.nama);
    }
    namaDiproses.set(kunci, artis.id);
    push(artis.id);
  }

  return ids;
}

module.exports = { LineupError, parseLineupInput, resolveLineupIds };
