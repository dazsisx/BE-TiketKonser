const { Op } = require('sequelize');
const { sequelize, Event, Artis, EventArtis, KategoriTiket, Pesanan } = require('../models');
const { removeUploadFile, removeUploadFileIfUnused } = require('../utils/uploadPaths');
const { resolveKategoriEvent, KATEGORI_EVENT, KELOMPOK_EVENT } = require('../utils/kategoriEvent');
const { normalizeKota, guessKota } = require('../utils/kotaEvent');
const { resolveVenueLayout, VENUE_LAYOUT_KEYS } = require('../utils/venueLayout');
const { normalizeTanggalWIB } = require('../utils/tanggalEvent');
const { catat, bedaField } = require('../services/auditService');
const { notifEventDipublikasikan } = require('../services/notifikasiService');

// Status event di database (ENUM events.status). 'aktif' = penjualan dibuka.
const STATUS_EVENT = ['draft', 'aktif', 'ditutup', 'selesai'];

// undefined/null/string kosong dianggap "tidak diisi"
const hasValue = (value) => value !== undefined && value !== null && String(value).trim() !== '';

// Hapus file poster lama hanya jika tidak ada event lain yang masih memakainya
const removePosterIfUnused = (stored) =>
  removeUploadFileIfUnused(
    stored,
    async () =>
      (await Event.count({ where: { [Op.or]: [{ image_url: stored }, { banner: stored }] } })) > 0
  );

const normalizeEvent = (event) => {
  if (!event) return null;
  const source = typeof event.toJSON === 'function' ? event.toJSON() : event;
  const artistId = source.artist_id ?? source.artis_id ?? null;
  const posterUrl = source.image_url ?? source.banner ?? source.poster ?? null;

  return {
    ...source,
    artis_id: artistId,
    artist_id: artistId,
    poster: posterUrl,
    image_url: posterUrl,
    banner: posterUrl,
  };
};

// @desc    Daftar kategori event + jumlah acara per kategori (FE membangun navigasi kategori dari sini)
// @route   GET /api/event/kategori
// @access  Public
const getKategoriEvent = async (req, res) => {
  try {
    const rows = await Event.findAll({
      attributes: ['kategori_event', [sequelize.fn('COUNT', sequelize.col('id')), 'jumlah']],
      where: { kategori_event: { [Op.ne]: null } },
      group: ['kategori_event'],
      raw: true,
    });
    const jumlahByLabel = Object.fromEntries(rows.map((r) => [r.kategori_event, Number(r.jumlah)]));
    const data = KATEGORI_EVENT.map((k) => ({ ...k, jumlah_acara: jumlahByLabel[k.label] || 0 }));
    return res.status(200).json({
      success: true,
      total: data.length,
      kelompok: KELOMPOK_EVENT,
      data,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

// @desc    Ambil semua event
// @route   GET /api/event
// @access  Public
const getAllEvent = async (req, res) => {
  try {
    // ?kategori=<slug atau label> (lihat GET /api/event/kategori untuk daftar lengkap). Kosong = semua event.
    const where = {};
    if (req.query.kategori) {
      const label = resolveKategoriEvent(req.query.kategori);
      if (!label) {
        return res.status(400).json({ success: false, message: 'Kategori event tidak dikenal.' });
      }
      where.kategori_event = label;
    }
    // ?kota=Jakarta (tidak peduli huruf besar/kecil, "Kota Bandung" sama dengan "bandung"). Kosong = semua kota.
    if (req.query.kota) {
      const kota = normalizeKota(req.query.kota);
      if (kota) where[Op.and] = [sequelize.where(sequelize.fn('lower', sequelize.col('Event.kota')), kota.toLowerCase())];
    }

    const events = await Event.findAll({
      where,
      include: [
        { model: Artis, as: 'artis', attributes: ['id', 'nama', 'foto', 'genre'] }, // backward compatibility
        { model: Artis, as: 'artis_lineup', attributes: ['id', 'nama', 'foto', 'genre'], through: { attributes: ['urutan'] } },
        { model: KategoriTiket, as: 'kategori_tiket' },
      ],
      order: [['tanggal', 'ASC']],
    });

    return res.status(200).json({
      success: true,
      total: events.length,
      data: events.map((event) => normalizeEvent(event)),
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

// @desc    Ambil detail satu event
// @route   GET /api/event/:id
// @access  Public
const getEventById = async (req, res) => {
  try {
    const event = await Event.findByPk(req.params.id, {
      include: [
        { model: Artis, as: 'artis' }, // backward compatibility
        { model: Artis, as: 'artis_lineup', attributes: ['id', 'nama', 'foto', 'genre'], through: { attributes: ['urutan'] } },
        { model: KategoriTiket, as: 'kategori_tiket' },
      ],
    });

    if (!event) {
      return res.status(404).json({
        success: false,
        message: 'Event tidak ditemukan.',
      });
    }

    const eventData = normalizeEvent(event);
    eventData.kategori_tiket = (eventData.kategori_tiket || []).map((k) => ({
      ...k,
      sisa_kuota: k.kuota - k.terjual,
    }));

    return res.status(200).json({
      success: true,
      data: eventData,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

// @desc    Tambah event baru
// @route   POST /api/event
// @access  Admin
const createEvent = async (req, res) => {
  let saved = false;
  try {
    const { 
      nama_event, deskripsi, tanggal, lokasi, kota, 
      artis_id, artist_id, artis_ids, // artis_ids = array untuk many-to-many
      kategori_event, venue_layout, status 
    } = req.body;
    
    // Parse artis_ids (bisa array atau JSON string dari FormData)
    let artistIds = [];
    if (artis_ids) {
      artistIds = typeof artis_ids === 'string' ? JSON.parse(artis_ids) : artis_ids;
    } else if (artis_id || artist_id) {
      // Backward compatibility: single artist
      artistIds = [Number(artis_id ?? artist_id)];
    }
    
    const resolvedKategori = resolveKategoriEvent(kategori_event);
    if (kategori_event && !resolvedKategori) {
      return res.status(400).json({ success: false, message: 'Kategori event tidak dikenal.' });
    }
    
    const resolvedLayout = resolveVenueLayout(venue_layout);
    if (hasValue(venue_layout) && !resolvedLayout) {
      return res.status(400).json({
        success: false,
        message: `Denah venue tidak dikenal. Pilihan: ${VENUE_LAYOUT_KEYS.join(', ')}.`,
      });
    }
    
    const resolvedStatus = hasValue(status) ? String(status).trim().toLowerCase() : 'aktif';
    if (!STATUS_EVENT.includes(resolvedStatus)) {
      return res.status(400).json({
        success: false,
        message: `Status event tidak valid. Pilihan: ${STATUS_EVENT.join(', ')}.`,
      });
    }

    if (!nama_event || !tanggal || !lokasi) {
      return res.status(400).json({
        success: false,
        message: 'Nama event, tanggal, dan lokasi wajib diisi.',
      });
    }
    
    // Validate artis_ids jika ada
    if (artistIds.length > 0) {
      const validArtists = await Artis.findAll({ where: { id: artistIds } });
      if (validArtists.length !== artistIds.length) {
        return res.status(404).json({
          success: false,
          message: 'Satu atau lebih artis tidak ditemukan.',
        });
      }
    }

    const event = await sequelize.transaction(async (t) => {
      const baru = await Event.create(
        {
          nama_event,
          deskripsi: deskripsi || null,
          tanggal: normalizeTanggalWIB(tanggal),
          lokasi,
          kota: normalizeKota(kota) ?? guessKota(lokasi),
          artist_id: artistIds[0] || null, // backward compatibility: simpan first artist
          kategori_event: resolvedKategori,
          venue_layout: resolvedLayout,
          image_url: req.file ? req.file.path : null,
          status: resolvedStatus,
        },
        { transaction: t }
      );
      
      // Insert ke event_artis (many-to-many)
      if (artistIds.length > 0) {
        await EventArtis.bulkCreate(
          artistIds.map((artisId, index) => ({
            event_id: baru.id,
            artis_id: artisId,
            urutan: index,
          })),
          { transaction: t }
        );
      }
      
      await catat(
        req,
        {
          aksi: 'event.buat',
          entitas: 'event',
          entitas_id: baru.id,
          ringkasan: `Membuat event "${baru.nama_event}" (status ${baru.status}, ${baru.lokasi}, ${artistIds.length} artis)`,
          sesudah: { 
            nama_event: baru.nama_event, 
            tanggal: baru.tanggal, 
            lokasi: baru.lokasi, 
            status: baru.status, 
            artis_ids: artistIds 
          },
        },
        { transaction: t }
      );
      return baru;
    });
    saved = true;

    if (event.status === 'aktif' && !event.published_notified_at) {
      try {
        await notifEventDipublikasikan(event);
        await event.update({ published_notified_at: new Date() });
      } catch (notificationError) {
        console.error('Notifikasi publikasi event gagal:', notificationError.message);
      }
    }

    return res.status(201).json({
      success: true,
      message: 'Event berhasil ditambahkan.',
      data: normalizeEvent(event),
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

// @desc    Update event
// @route   PUT /api/event/:id
// @access  Admin
const updateEvent = async (req, res) => {
  let saved = false;
  try {
    const event = await Event.findByPk(req.params.id);

    if (!event) {
      return res.status(404).json({
        success: false,
        message: 'Event tidak ditemukan.',
      });
    }

    const { nama_event, deskripsi, tanggal, lokasi, kota, artis_id, artist_id, artis_ids, status, kategori_event, venue_layout } = req.body;
    
    // Parse artis_ids (array atau JSON string)
    let artistIds = [];
    if (artis_ids) {
      artistIds = typeof artis_ids === 'string' ? JSON.parse(artis_ids) : artis_ids;
    } else if (artis_id || artist_id) {
      // Backward compatibility: single artist
      const id = Number(artis_id ?? artist_id);
      if (id) artistIds = [id];
    }
    
    // Validate artis_ids jika ada
    if (artistIds.length > 0) {
      const validArtists = await Artis.findAll({ where: { id: artistIds } });
      if (validArtists.length !== artistIds.length) {
        return res.status(404).json({
          success: false,
          message: 'Satu atau lebih artis tidak ditemukan.',
        });
      }
    }
    
    // undefined = tidak diubah; string kosong = hapus kategori; selain itu harus valid
    let nextKategori = event.kategori_event;
    if (kategori_event !== undefined) {
      nextKategori = resolveKategoriEvent(kategori_event);
      if (String(kategori_event).trim() && !nextKategori) {
        return res.status(400).json({ success: false, message: 'Kategori event tidak dikenal.' });
      }
    }
    // undefined = tidak diubah; string kosong = otomatis (null); selain itu harus denah yang dikenal
    let nextLayout = event.venue_layout;
    if (venue_layout !== undefined) {
      nextLayout = resolveVenueLayout(venue_layout);
      if (hasValue(venue_layout) && !nextLayout) {
        return res.status(400).json({
          success: false,
          message: `Denah venue tidak dikenal. Pilihan: ${VENUE_LAYOUT_KEYS.join(', ')}.`,
        });
      }
    }
    // undefined/kosong = tidak diubah; selain itu harus salah satu status yang dikenal
    let nextStatus = event.status;
    if (hasValue(status)) {
      nextStatus = String(status).trim().toLowerCase();
      if (!STATUS_EVENT.includes(nextStatus)) {
        return res.status(400).json({
          success: false,
          message: `Status event tidak valid. Pilihan: ${STATUS_EVENT.join(', ')}.`,
        });
      }
    }
    // undefined = tidak diubah; string kosong = tebak ulang dari lokasi
    const nextLokasi = lokasi || event.lokasi;
    const nextKota = kota !== undefined ? (normalizeKota(kota) ?? guessKota(nextLokasi)) : event.kota;
    const nextImageUrl = req.file ? req.file.path : (req.body.image_url ?? req.body.poster ?? event.image_url ?? event.poster ?? null);

    const oldPoster = event.image_url || event.banner || event.poster || null;

    const CATAT_FIELD = ['nama_event', 'tanggal', 'lokasi', 'kota', 'artist_id', 'kategori_event', 'venue_layout', 'status', 'image_url', 'deskripsi'];
    const baruDipublikasikan = event.status !== 'aktif' && nextStatus === 'aktif' && !event.published_notified_at;
    await sequelize.transaction(async (t) => {
      const lama = event.toJSON();
      await event.update(
        {
          nama_event: nama_event || event.nama_event,
          deskripsi: deskripsi !== undefined ? deskripsi : event.deskripsi,
          tanggal: tanggal ? normalizeTanggalWIB(tanggal) : event.tanggal,
          lokasi: nextLokasi,
          kota: nextKota,
          artist_id: artistIds[0] || null, // backward compatibility
          kategori_event: nextKategori,
          venue_layout: nextLayout,
          image_url: nextImageUrl,
          status: nextStatus,
        },
        { transaction: t }
      );
      
      // Update event_artis (many-to-many) jika artis_ids di-provide
      if (artis_ids !== undefined) {
        // Hapus existing relations
        await EventArtis.destroy({ where: { event_id: event.id }, transaction: t });
        
        // Insert new relations
        if (artistIds.length > 0) {
          await EventArtis.bulkCreate(
            artistIds.map((artisId, index) => ({
              event_id: event.id,
              artis_id: artisId,
              urutan: index,
            })),
            { transaction: t }
          );
        }
      }
      
      const beda = bedaField(lama, event.toJSON(), CATAT_FIELD);
      if (beda) {
        // Deskripsi panjang tidak disalin ke audit; cukup ditandai berubah.
        if (beda.sesudah.deskripsi !== undefined) { beda.sebelum.deskripsi = '(diubah)'; beda.sesudah.deskripsi = '(diubah)'; }
        await catat(
          req,
          {
            aksi: 'event.ubah',
            entitas: 'event',
            entitas_id: event.id,
            ringkasan: `Mengubah event "${lama.nama_event}": ${Object.keys(beda.sesudah).join(', ')}${artis_ids !== undefined ? ` (${artistIds.length} artis)` : ''}`,
            ...beda,
          },
          { transaction: t }
        );
      }
    });
    saved = true;

    if (baruDipublikasikan) {
      try {
        await notifEventDipublikasikan(event);
        await event.update({ published_notified_at: new Date() });
      } catch (notificationError) {
        console.error('Notifikasi publikasi event gagal:', notificationError.message);
      }
    }

    // File lama dihapus hanya setelah DB berhasil diperbarui
    if (req.file && oldPoster && oldPoster !== nextImageUrl) {
      await removePosterIfUnused(oldPoster);
    }

    return res.status(200).json({
      success: true,
      message: 'Event berhasil diperbarui.',
      data: normalizeEvent(event),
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

// @desc    Hapus event
// @route   DELETE /api/event/:id?force=true
// @access  Admin
const deleteEvent = async (req, res) => {
  try {
    const forceDelete = req.query.force === 'true';
    const posterPaths = [];

    await sequelize.transaction(async (t) => {
      const event = await Event.findByPk(req.params.id, { transaction: t });

      if (!event) {
        const err = new Error('Event tidak ditemukan.');
        err.status = 404;
        throw err;
      }

      // Kunci kategori tiket event ini. Pembuatan pesanan juga mengunci baris kategori,
      // jadi pesanan baru tidak bisa menyelinap masuk saat event sedang dihapus.
      await KategoriTiket.findAll({
        where: { event_id: event.id },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      // Hitung pesanan yang ada
      const jumlahPesanan = await Pesanan.count({ where: { event_id: event.id }, transaction: t });
      
      if (jumlahPesanan > 0 && !forceDelete) {
        // Normal delete: reject jika ada pesanan
        const err = new Error(
          `Event tidak bisa dihapus karena sudah memiliki ${jumlahPesanan} pesanan. Gunakan "tutup penjualan" untuk menghentikan penjualan.`
        );
        err.status = 409;
        throw err;
      }

      if (forceDelete && jumlahPesanan > 0) {
        // FORCE DELETE: Hapus cascade semua data terkait
        const { Tiket, Wishlist, EventPetugas, Notifikasi } = require('../models');
        
        // 1. Hapus tiket dari pesanan event ini
        const pesananIds = (await Pesanan.findAll({
          where: { event_id: event.id },
          attributes: ['id'],
          transaction: t,
          raw: true,
        })).map(p => p.id);
        
        if (pesananIds.length > 0) {
          await Tiket.destroy({ where: { pesanan_id: pesananIds }, transaction: t });
          await Notifikasi.destroy({ where: { pesanan_id: pesananIds }, transaction: t });
        }
        
        // 2. Hapus pesanan event ini
        await Pesanan.destroy({ where: { event_id: event.id }, transaction: t });
        
        // 3. Hapus wishlist
        await Wishlist.destroy({ where: { event_id: event.id }, transaction: t });
        
        // 4. Hapus penugasan petugas (event_petugas sudah punya ON DELETE CASCADE, tapi hapus eksplisit lebih aman)
        await EventPetugas.destroy({ where: { event_id: event.id }, transaction: t });
        
        // 5. Hapus kategori tiket
        await KategoriTiket.destroy({ where: { event_id: event.id }, transaction: t });
        
        // 6. Hapus event
        await event.destroy({ transaction: t });
        
        await catat(
          req,
          {
            aksi: 'event.force_hapus',
            entitas: 'event',
            entitas_id: event.id,
            ringkasan: `FORCE DELETE event "${event.nama_event}" beserta ${jumlahPesanan} pesanan dan data terkait`,
            sebelum: { nama_event: event.nama_event, tanggal: event.tanggal, status: event.status, jumlah_pesanan: jumlahPesanan },
          },
          { transaction: t }
        );
      } else {
        // Normal delete tanpa pesanan
        await KategoriTiket.destroy({ where: { event_id: event.id }, transaction: t });
        await event.destroy({ transaction: t });
        await catat(
          req,
          {
            aksi: 'event.hapus',
            entitas: 'event',
            entitas_id: event.id,
            ringkasan: `Menghapus event "${event.nama_event}" (tanpa pesanan)`,
            sebelum: { nama_event: event.nama_event, tanggal: event.tanggal, status: event.status },
          },
          { transaction: t }
        );
      }

      posterPaths.push(...[event.image_url, event.banner].filter(Boolean));
    });

    // File dihapus hanya setelah transaksi DB berhasil (commit)
    for (const stored of [...new Set(posterPaths)]) {
      await removePosterIfUnused(stored);
    }

    return res.status(200).json({
      success: true,
      message: forceDelete ? 'Event dan semua data terkait berhasil dihapus (force delete).' : 'Event berhasil dihapus.',
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    if (error.name === 'SequelizeForeignKeyConstraintError') {
      return res.status(409).json({
        success: false,
        message: 'Event tidak bisa dihapus karena masih terhubung dengan data lain.',
      });
    }
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

// @desc    Tutup penjualan tiket suatu event
// @route   PATCH /api/event/:id/tutup
// @access  Admin
const tutupEvent = async (req, res) => {
  try {
    const event = await Event.findByPk(req.params.id);

    if (!event) {
      return res.status(404).json({
        success: false,
        message: 'Event tidak ditemukan.',
      });
    }

    const statusLama = event.status;
    await sequelize.transaction(async (t) => {
      await event.update({ status: 'ditutup' }, { transaction: t });
      await catat(
        req,
        {
          aksi: 'event.tutup',
          entitas: 'event',
          entitas_id: event.id,
          ringkasan: `Menutup penjualan tiket event "${event.nama_event}"`,
          sebelum: { status: statusLama },
          sesudah: { status: 'ditutup' },
        },
        { transaction: t }
      );
    });

    return res.status(200).json({
      success: true,
      message: 'Penjualan tiket event berhasil ditutup.',
      data: event,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

// @desc    Buka kembali penjualan tiket suatu event
// @route   PATCH /api/event/:id/buka
// @access  Admin
const bukaEvent = async (req, res) => {
  try {
    const event = await Event.findByPk(req.params.id);

    if (!event) {
      return res.status(404).json({
        success: false,
        message: 'Event tidak ditemukan.',
      });
    }

    const statusLama = event.status;
    await sequelize.transaction(async (t) => {
      await event.update({ status: 'aktif' }, { transaction: t });
      await catat(
        req,
        {
          aksi: 'event.buka',
          entitas: 'event',
          entitas_id: event.id,
          ringkasan: `Membuka penjualan tiket event "${event.nama_event}"`,
          sebelum: { status: statusLama },
          sesudah: { status: 'aktif' },
        },
        { transaction: t }
      );
    });

    if (statusLama !== 'aktif' && !event.published_notified_at) {
      try {
        await notifEventDipublikasikan(event);
        await event.update({ published_notified_at: new Date() });
      } catch (notificationError) {
        console.error('Notifikasi publikasi event gagal:', notificationError.message);
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Penjualan tiket event berhasil dibuka.',
      data: event,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
      error: error.message,
    });
  }
};

module.exports = {
  getKategoriEvent,
  getAllEvent,
  getEventById,
  createEvent,
  updateEvent,
  deleteEvent,
  tutupEvent,
  bukaEvent,
  normalizeEvent, // dipakai offlineController (daftar event loket)
};
