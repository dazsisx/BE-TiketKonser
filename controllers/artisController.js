const { sequelize, Artis, Event } = require('../models');
const { catat, bedaField } = require('../services/auditService');
const { removeUploadFile, removeUploadFileIfUnused } = require('../utils/uploadPaths');

// Hapus file foto lama hanya jika tidak ada artis lain yang masih memakainya
const removeFotoIfUnused = (stored) =>
  removeUploadFileIfUnused(stored, async () => (await Artis.count({ where: { foto: stored } })) > 0);

// @desc    Ambil semua artis
// @route   GET /api/artis
// @access  Public
const getAllArtis = async (req, res) => {
  try {
    const artis = await Artis.findAll({
      order: [['nama', 'ASC']],
    });

    return res.status(200).json({
      success: true,
      total: artis.length,
      data: artis,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

// @desc    Ambil detail satu artis
// @route   GET /api/artis/:id
// @access  Public
const getArtisById = async (req, res) => {
  try {
    const artis = await Artis.findByPk(req.params.id, {
      include: [{ model: Event, as: 'events' }],
    });

    if (!artis) {
      return res.status(404).json({
        success: false,
        message: 'Artis tidak ditemukan.',
      });
    }

    return res.status(200).json({
      success: true,
      data: artis,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

// @desc    Tambah artis baru
// @route   POST /api/artis
// @access  Admin
const createArtis = async (req, res) => {
  let saved = false;
  try {
    const { nama, bio, genre } = req.body;

    if (!nama) {
      return res.status(400).json({
        success: false,
        message: 'Nama artis wajib diisi.',
      });
    }

    const artis = await sequelize.transaction(async (t) => {
      const baru = await Artis.create(
        {
          nama,
          bio: bio || null,
          genre: genre || null,
          foto: req.file ? req.file.path : null,
        },
        { transaction: t }
      );
      await catat(
        req,
        { aksi: 'artis.buat', entitas: 'artis', entitas_id: baru.id, ringkasan: `Menambah artis "${baru.nama}"`, sesudah: { nama: baru.nama, genre: baru.genre } },
        { transaction: t }
      );
      return baru;
    });
    saved = true;

    return res.status(201).json({
      success: true,
      message: 'Artis berhasil ditambahkan.',
      data: artis,
    });
  } catch (error) {
    if (error.name === 'SequelizeValidationError') {
      return res.status(400).json({
        success: false,
        message: error.errors.map((e) => e.message).join(', '),
      });
    }
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  } finally {
    // Request gagal/ditolak: file yang baru diupload tidak boleh jadi yatim
    if (!saved && req.file) await removeUploadFile(req.file.path);
  }
};

// @desc    Update artis
// @route   PUT /api/artis/:id
// @access  Admin
const updateArtis = async (req, res) => {
  let saved = false;
  try {
    const artis = await Artis.findByPk(req.params.id);

    if (!artis) {
      return res.status(404).json({
        success: false,
        message: 'Artis tidak ditemukan.',
      });
    }

    const { nama, bio, genre } = req.body;

    const oldFoto = artis.foto;

    await sequelize.transaction(async (t) => {
      const lama = artis.toJSON();
      await artis.update(
        {
          nama: nama || artis.nama,
          bio: bio !== undefined ? bio : artis.bio,
          genre: genre !== undefined ? genre : artis.genre,
          foto: req.file ? req.file.path : artis.foto,
        },
        { transaction: t }
      );
      const beda = bedaField(lama, artis.toJSON(), ['nama', 'genre', 'foto', 'bio']);
      if (beda) {
        if (beda.sesudah.bio !== undefined) { beda.sebelum.bio = '(diubah)'; beda.sesudah.bio = '(diubah)'; }
        await catat(
          req,
          { aksi: 'artis.ubah', entitas: 'artis', entitas_id: artis.id, ringkasan: `Mengubah artis "${lama.nama}": ${Object.keys(beda.sesudah).join(', ')}`, ...beda },
          { transaction: t }
        );
      }
    });
    saved = true;

    // Foto lama dihapus hanya setelah DB berhasil diperbarui
    if (req.file && oldFoto && oldFoto !== req.file.path) {
      await removeFotoIfUnused(oldFoto);
    }

    return res.status(200).json({
      success: true,
      message: 'Artis berhasil diperbarui.',
      data: artis,
    });
  } catch (error) {
    if (error.name === 'SequelizeValidationError') {
      return res.status(400).json({
        success: false,
        message: error.errors.map((e) => e.message).join(', '),
      });
    }
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  } finally {
    if (!saved && req.file) await removeUploadFile(req.file.path);
  }
};

// @desc    Hapus artis
// @route   DELETE /api/artis/:id
// @access  Admin
const deleteArtis = async (req, res) => {
  try {
    const artis = await Artis.findByPk(req.params.id);

    if (!artis) {
      return res.status(404).json({
        success: false,
        message: 'Artis tidak ditemukan.',
      });
    }

    const eventCount = await Event.count({ where: { artist_id: artis.id } });
    if (eventCount > 0) {
      return res.status(409).json({
        success: false,
        message: `Artis masih digunakan oleh ${eventCount} acara. Hapus atau ubah acara tersebut terlebih dahulu.`,
      });
    }

    await sequelize.transaction(async (t) => {
      await artis.destroy({ transaction: t });
      await catat(
        req,
        { aksi: 'artis.hapus', entitas: 'artis', entitas_id: artis.id, ringkasan: `Menghapus artis "${artis.nama}"`, sebelum: { nama: artis.nama, genre: artis.genre } },
        { transaction: t }
      );
    });

    // Hapus foto hanya setelah record berhasil dihapus
    if (artis.foto) await removeFotoIfUnused(artis.foto);

    return res.status(200).json({
      success: true,
      message: 'Artis berhasil dihapus.',
    });
  } catch (error) {
    if (error.name === 'SequelizeForeignKeyConstraintError') {
      return res.status(409).json({
        success: false,
        message: 'Artis masih digunakan oleh acara. Hapus atau ubah acara tersebut terlebih dahulu.',
      });
    }
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

module.exports = { getAllArtis, getArtisById, createArtis, updateArtis, deleteArtis };