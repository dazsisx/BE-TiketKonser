// CRUD master kategori event.
//   GET    /api/event/kategori         publik   daftar + jumlah acara (dipakai navbar/halaman kategori dan dashboard admin)
//   POST   /api/event/kategori         admin    tambah
//   PUT    /api/event/kategori/:id     admin    ubah (nama baru ikut diterapkan ke semua acara yang memakainya)
//   DELETE /api/event/kategori/:id     admin    hapus; kategori yang masih dipakai acara ditolak (409) kecuali ?alihkan=<id|none>
const { Op } = require('sequelize');
const { sequelize, Event, KategoriEvent } = require('../models');
const { KELOMPOK_EVENT } = require('../utils/kategoriEvent');
const { urutanBerikut } = require('../services/kategoriEventService');
const { catat, bedaField } = require('../services/auditService');

const BATAS = { label: 30, slug: 60, ikon: 40, tagline: 160, deskripsi: 500 };
const KELOMPOK_KEYS = KELOMPOK_EVENT.map((k) => k.key);
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const IKON_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// "semua" dipakai FE untuk halaman gabungan /kategori/semua, jadi tidak boleh jadi slug kategori.
const SLUG_TERPAKAI_FE = ['semua'];
const FIELD_AUDIT = ['label', 'slug', 'kelompok', 'ikon', 'tagline', 'deskripsi'];

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const rapikan = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const buatSlug = (teks) =>
  rapikan(teks).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' dan ')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, BATAS.slug);

const keJson = (k, jumlah = 0) => ({ ...k.toJSON(), jumlah_acara: jumlah });

const hitungPerLabel = async (transaction) => {
  const rows = await Event.findAll({
    attributes: ['kategori_event', [sequelize.fn('COUNT', sequelize.col('id')), 'jumlah']],
    where: { kategori_event: { [Op.ne]: null } },
    group: ['kategori_event'],
    raw: true,
    transaction,
  });
  return Object.fromEntries(rows.map((r) => [r.kategori_event, Number(r.jumlah)]));
};

/** Validasi + normalisasi input. `lama` = baris yang sedang diubah (PUT); tanpa `lama` = tambah baru. */
function bacaInput(body, lama) {
  const baru = lama ? lama.toJSON() : { ikon: 'tag', tagline: '', deskripsi: '', kelompok: 'gaya-hidup' };
  const ada = (k) => body[k] !== undefined;

  if (!lama || ada('label')) {
    const label = rapikan(body.label);
    if (!label) throw new InputError('Nama kategori tidak boleh kosong.');
    if (label.length > BATAS.label) throw new InputError(`Nama kategori maksimal ${BATAS.label} karakter.`);
    baru.label = label;
  }
  if (!lama && !ada('slug')) baru.slug = buatSlug(baru.label);
  if (ada('slug')) baru.slug = rapikan(body.slug).toLowerCase() || buatSlug(baru.label);
  if (!baru.slug || !SLUG_RE.test(baru.slug) || baru.slug.length > BATAS.slug) {
    throw new InputError('Slug hanya boleh huruf kecil, angka, dan tanda hubung (contoh: musik-live).');
  }
  if (SLUG_TERPAKAI_FE.includes(baru.slug)) {
    throw new InputError(`Slug "${baru.slug}" dicadangkan untuk halaman gabungan semua acara. Gunakan slug lain.`);
  }
  if (ada('kelompok')) {
    const kelompok = rapikan(body.kelompok);
    if (!KELOMPOK_KEYS.includes(kelompok)) throw new InputError(`Kelompok tidak dikenal. Pilihan: ${KELOMPOK_KEYS.join(', ')}.`);
    baru.kelompok = kelompok;
  }
  if (ada('ikon')) {
    const ikon = rapikan(body.ikon).toLowerCase() || 'tag';
    if (!IKON_RE.test(ikon) || ikon.length > BATAS.ikon) throw new InputError('Nama ikon tidak valid (huruf kecil, angka, tanda hubung).');
    baru.ikon = ikon;
  }
  if (ada('tagline')) {
    baru.tagline = rapikan(body.tagline);
    if (baru.tagline.length > BATAS.tagline) throw new InputError(`Tagline maksimal ${BATAS.tagline} karakter.`);
  }
  if (ada('deskripsi')) {
    baru.deskripsi = rapikan(body.deskripsi);
    if (baru.deskripsi.length > BATAS.deskripsi) throw new InputError(`Deskripsi maksimal ${BATAS.deskripsi} karakter.`);
  }
  return baru;
}

/** Nama dan slug harus unik (nama tanpa membedakan huruf besar/kecil). */
async function pastikanUnik(baru, idSendiri, transaction) {
  const lain = idSendiri ? { id: { [Op.ne]: idSendiri } } : {};
  const kembar = await KategoriEvent.findOne({
    where: {
      ...lain,
      [Op.or]: [sequelize.where(sequelize.fn('lower', sequelize.col('label')), baru.label.toLowerCase()), { slug: baru.slug }],
    },
    transaction,
  });
  if (kembar) {
    const namaSama = kembar.label.toLowerCase() === baru.label.toLowerCase();
    throw new InputError(namaSama ? `Kategori "${kembar.label}" sudah ada.` : `Slug "${baru.slug}" sudah dipakai kategori "${kembar.label}".`, 409);
  }
}

const idDariParams = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new InputError('ID kategori tidak valid.');
  return id;
};

const tanganiError = (res, error) => {
  if (error instanceof InputError) return res.status(error.status).json({ success: false, message: error.message });
  if (error.name === 'SequelizeUniqueConstraintError') {
    return res.status(409).json({ success: false, message: 'Nama atau slug kategori sudah dipakai.' });
  }
  if (error.name === 'SequelizeForeignKeyConstraintError') {
    return res.status(409).json({ success: false, message: 'Kategori masih dipakai acara dan tidak dapat dihapus.' });
  }
  console.error(error);
  return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.' });
};

// @route GET /api/event/kategori  (publik; harus didaftarkan sebelum /:id)
const getKategoriEvent = async (req, res) => {
  try {
    const [kategori, jumlah] = await Promise.all([
      KategoriEvent.findAll({ order: [['urutan', 'ASC'], ['id', 'ASC']] }),
      hitungPerLabel(),
    ]);
    const data = kategori.map((k) => keJson(k, jumlah[k.label] || 0));
    return res.status(200).json({ success: true, total: data.length, kelompok: KELOMPOK_EVENT, data });
  } catch (error) {
    return tanganiError(res, error);
  }
};

// @route POST /api/event/kategori
const buatKategoriEvent = async (req, res) => {
  try {
    const baru = bacaInput(req.body || {});
    const dibuat = await sequelize.transaction(async (t) => {
      await pastikanUnik(baru, null, t);
      const k = await KategoriEvent.create(
        { slug: baru.slug, label: baru.label, kelompok: baru.kelompok, ikon: baru.ikon, tagline: baru.tagline, deskripsi: baru.deskripsi, urutan: await urutanBerikut(t) },
        { transaction: t }
      );
      await catat(req, {
        aksi: 'kategori_event.buat', entitas: 'kategori_event', entitas_id: k.id,
        ringkasan: `Menambah kategori acara "${k.label}" (${k.slug})`,
        sesudah: { label: k.label, slug: k.slug, kelompok: k.kelompok },
      }, { transaction: t });
      return k;
    });
    return res.status(201).json({ success: true, message: `Kategori "${dibuat.label}" berhasil ditambahkan.`, data: keJson(dibuat, 0) });
  } catch (error) {
    return tanganiError(res, error);
  }
};

// @route PUT /api/event/kategori/:id
const ubahKategoriEvent = async (req, res) => {
  try {
    const id = idDariParams(req);
    const hasil = await sequelize.transaction(async (t) => {
      const k = await KategoriEvent.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
      if (!k) throw new InputError('Kategori tidak ditemukan.', 404);
      const lama = k.toJSON();
      const baru = bacaInput(req.body || {}, k);
      await pastikanUnik(baru, id, t);
      await k.update(
        { slug: baru.slug, label: baru.label, kelompok: baru.kelompok, ikon: baru.ikon, tagline: baru.tagline, deskripsi: baru.deskripsi },
        { transaction: t }
      );
      // Nama baru ikut ke acara yang memakai nama lama. Dengan FK ON UPDATE CASCADE ini sudah terjadi otomatis (0 baris di sini).
      if (lama.label !== baru.label) {
        await Event.update({ kategori_event: baru.label }, { where: { kategori_event: lama.label }, transaction: t });
      }
      const beda = bedaField(lama, baru, FIELD_AUDIT);
      if (beda) {
        await catat(req, {
          aksi: 'kategori_event.ubah', entitas: 'kategori_event', entitas_id: id,
          ringkasan: `Mengubah kategori acara "${lama.label}": ${Object.keys(beda.sesudah).join(', ')}`,
          ...beda,
        }, { transaction: t });
      }
      return k;
    });
    const jumlah = await hitungPerLabel();
    return res.status(200).json({ success: true, message: `Kategori "${hasil.label}" berhasil diperbarui.`, data: keJson(hasil, jumlah[hasil.label] || 0) });
  } catch (error) {
    return tanganiError(res, error);
  }
};

// @route DELETE /api/event/kategori/:id[?alihkan=<id kategori lain>|none]
const hapusKategoriEvent = async (req, res) => {
  try {
    const id = idDariParams(req);
    const alihkan = req.query.alihkan === undefined ? null : String(req.query.alihkan).trim().toLowerCase();

    const hasil = await sequelize.transaction(async (t) => {
      const k = await KategoriEvent.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
      if (!k) throw new InputError('Kategori tidak ditemukan.', 404);

      const dipakai = await Event.count({ where: { kategori_event: k.label }, transaction: t });
      let dialihkanKe = null;
      if (dipakai > 0) {
        if (!alihkan) {
          const e = new InputError(
            `Kategori "${k.label}" masih dipakai ${dipakai} acara. Pindahkan acara ke kategori lain atau kosongkan kategorinya terlebih dahulu.`,
            409
          );
          e.jumlah_acara = dipakai;
          throw e;
        }
        if (alihkan === 'none') {
          await Event.update({ kategori_event: null }, { where: { kategori_event: k.label }, transaction: t });
        } else {
          const tujuanId = Number(alihkan);
          if (!Number.isInteger(tujuanId) || tujuanId <= 0 || tujuanId === id) throw new InputError('Kategori tujuan pemindahan tidak valid.');
          const tujuan = await KategoriEvent.findByPk(tujuanId, { transaction: t });
          if (!tujuan) throw new InputError('Kategori tujuan pemindahan tidak ditemukan.', 404);
          await Event.update({ kategori_event: tujuan.label }, { where: { kategori_event: k.label }, transaction: t });
          dialihkanKe = tujuan.label;
        }
      }

      const sebelum = { label: k.label, slug: k.slug, kelompok: k.kelompok };
      await k.destroy({ transaction: t });
      await catat(req, {
        aksi: 'kategori_event.hapus', entitas: 'kategori_event', entitas_id: id,
        ringkasan: `Menghapus kategori acara "${sebelum.label}"${dipakai ? ` (${dipakai} acara ${dialihkanKe ? `dipindah ke "${dialihkanKe}"` : 'dikosongkan kategorinya'})` : ''}`,
        sebelum,
      }, { transaction: t });
      return { label: sebelum.label, dipindahkan: dipakai, dialihkanKe };
    });

    return res.status(200).json({
      success: true,
      message: `Kategori "${hasil.label}" berhasil dihapus.${hasil.dipindahkan ? ` ${hasil.dipindahkan} acara ${hasil.dialihkanKe ? `dipindah ke "${hasil.dialihkanKe}"` : 'kini tanpa kategori'}.` : ''}`,
      data: { jumlah_acara_dialihkan: hasil.dipindahkan },
    });
  } catch (error) {
    if (error instanceof InputError && error.jumlah_acara !== undefined) {
      return res.status(error.status).json({ success: false, message: error.message, jumlah_acara: error.jumlah_acara });
    }
    return tanganiError(res, error);
  }
};

module.exports = { getKategoriEvent, buatKategoriEvent, ubahKategoriEvent, hapusKategoriEvent, buatSlug };
