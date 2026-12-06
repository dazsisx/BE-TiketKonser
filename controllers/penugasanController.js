// Penugasan petugas loket (admin_offline) ke event. Semua endpoint di sini khusus admin.
const { sequelize, Event, User, EventPetugas } = require('../models');
const { modeTanpaPetugas, jumlahPetugasEvent, httpError, ROLE_PETUGAS } = require('../utils/penugasan');
const { catat } = require('../services/auditService');

const isPositiveInt = (v) => /^\d+$/.test(String(v)) && Number(v) > 0;

const handleError = (res, error) => {
  if (error.status) {
    return res.status(error.status).json({
      success: false,
      message: error.message,
      ...(error.kode ? { kode: error.kode } : {}),
    });
  }
  console.error(error);
  return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.' });
};

const cariEvent = async (id, opts = {}) => {
  if (!isPositiveInt(id)) throw httpError(404, 'Event tidak ditemukan.');
  const event = await Event.findByPk(Number(id), {
    attributes: ['id', 'nama_event', 'tanggal', 'status'],
    ...opts,
  });
  if (!event) throw httpError(404, 'Event tidak ditemukan.');
  return event;
};

// Ringkasan status akses event: siapa yang boleh menjual dan apakah event terbuka untuk semua petugas.
const bentukDaftar = async (event) => {
  const rows = await EventPetugas.findAll({
    where: { event_id: event.id },
    include: [
      { model: User, as: 'petugas', attributes: ['id', 'nama', 'email', 'role'] },
      { model: User, as: 'penugas', attributes: ['id', 'nama'] },
    ],
    order: [['dibuat_pada', 'ASC'], ['id', 'ASC']],
  });
  const mode = modeTanpaPetugas();
  return {
    event: { id: event.id, nama_event: event.nama_event, tanggal: event.tanggal, status: event.status },
    petugas: rows.map((row) => ({
      user_id: row.user_id,
      nama: row.petugas?.nama ?? null,
      email: row.petugas?.email ?? null,
      // Akun yang rolenya sudah bukan admin_offline tetap tampil agar admin bisa membersihkannya.
      role: row.petugas?.role ?? null,
      ditugaskan_oleh: row.penugas?.nama ?? null,
      dibuat_pada: row.dibuat_pada,
    })),
    mode_tanpa_petugas: mode,
    // true = belum ada petugas dan modenya "terbuka": semua admin_offline boleh menjual event ini.
    terbuka_untuk_semua: rows.length === 0 && mode === 'terbuka',
  };
};

// @route   GET /api/offline/petugas   (admin) — semua akun admin_offline, untuk pilihan penugasan
const listPetugasLoket = async (req, res) => {
  try {
    // Hanya akun aktif: petugas yang dinonaktifkan tidak muncul sebagai pilihan penugasan.
    const users = await User.findAll({
      where: { role: ROLE_PETUGAS, aktif: true },
      attributes: ['id', 'nama', 'email'],
      order: [['nama', 'ASC'], ['id', 'ASC']],
    });
    return res.status(200).json({ success: true, total: users.length, data: users });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   GET /api/offline/penugasan   (admin) — jumlah petugas per event (untuk daftar event di admin)
const ringkasanPenugasan = async (req, res) => {
  try {
    const [rows] = await sequelize.query(
      `SELECT e.id AS event_id, COUNT(ep.id)::int AS jumlah_petugas
         FROM events e
         LEFT JOIN event_petugas ep ON ep.event_id = e.id
        GROUP BY e.id
        ORDER BY e.id`
    );
    return res.status(200).json({
      success: true,
      mode_tanpa_petugas: modeTanpaPetugas(),
      data: rows.map((r) => ({ event_id: Number(r.event_id), jumlah_petugas: Number(r.jumlah_petugas) })),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   GET /api/offline/event/:id/petugas   (admin)
const listPetugasEvent = async (req, res) => {
  try {
    const event = await cariEvent(req.params.id);
    return res.status(200).json({ success: true, data: await bentukDaftar(event) });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   POST /api/offline/event/:id/petugas   body: { user_id } atau { user_ids: [..] }   (admin)
// Idempotent: petugas yang sudah ditugaskan dilewati, bukan error.
const tambahPetugasEvent = async (req, res) => {
  try {
    const event = await cariEvent(req.params.id);

    const mentah = Array.isArray(req.body.user_ids)
      ? req.body.user_ids
      : req.body.user_id !== undefined
        ? [req.body.user_id]
        : [];
    if (!mentah.length || mentah.length > 100 || !mentah.every(isPositiveInt)) {
      throw httpError(400, 'user_id wajib diisi (satu ID, atau user_ids berisi 1-100 ID).');
    }
    const ids = [...new Set(mentah.map(Number))];

    const users = await User.findAll({ where: { id: ids }, attributes: ['id', 'nama', 'role', 'aktif'] });
    if (users.length !== ids.length) throw httpError(404, 'Ada akun petugas yang tidak ditemukan.');
    if (users.some((u) => u.role !== ROLE_PETUGAS)) {
      throw httpError(400, 'Hanya akun dengan role admin_offline yang bisa ditugaskan.');
    }
    if (users.some((u) => !u.aktif)) {
      throw httpError(400, 'Akun yang dinonaktifkan tidak bisa ditugaskan. Aktifkan dulu akunnya.');
    }
    const namaPetugas = new Map(users.map((u) => [u.id, u.nama]));

    let ditambahkan = 0;
    await sequelize.transaction(async (t) => {
      for (const userId of ids) {
        const [, dibuat] = await EventPetugas.findOrCreate({
          where: { event_id: event.id, user_id: userId },
          defaults: { dibuat_oleh: req.user.id },
          transaction: t,
        });
        if (dibuat) {
          ditambahkan += 1;
          await catat(
            req,
            {
              aksi: 'penugasan.tambah',
              entitas: 'event',
              entitas_id: event.id,
              ringkasan: `Menugaskan petugas ${namaPetugas.get(userId)} ke event "${event.nama_event}"`,
              sesudah: { petugas_id: userId },
            },
            { transaction: t }
          );
        }
      }
    });

    return res.status(ditambahkan ? 201 : 200).json({
      success: true,
      message: ditambahkan
        ? `${ditambahkan} petugas ditugaskan ke event ini.`
        : 'Petugas tersebut sudah ditugaskan sebelumnya.',
      ditambahkan,
      data: await bentukDaftar(event),
    });
  } catch (error) {
    // Dua admin menambahkan petugas yang sama berbarengan: indeks unik menolak yang kedua; hasil akhirnya sama.
    if (error.name === 'SequelizeUniqueConstraintError') {
      const event = await Event.findByPk(Number(req.params.id), { attributes: ['id', 'nama_event', 'tanggal', 'status'] });
      return res.status(200).json({
        success: true,
        message: 'Petugas tersebut sudah ditugaskan sebelumnya.',
        ditambahkan: 0,
        data: await bentukDaftar(event),
      });
    }
    return handleError(res, error);
  }
};

// @route   DELETE /api/offline/event/:id/petugas/:userId?konfirmasi=1   (admin)
// Mencabut petugas TERAKHIR dari event membuat event kembali terbuka untuk semua petugas loket
// (mode "terbuka"), jadi butuh konfirmasi eksplisit agar pencabutan tidak membuka akses secara tidak sengaja.
const hapusPetugasEvent = async (req, res) => {
  try {
    const event = await cariEvent(req.params.id);
    if (!isPositiveInt(req.params.userId)) throw httpError(404, 'Penugasan tidak ditemukan.');
    const userId = Number(req.params.userId);
    const konfirmasi = ['1', 'true', 'ya'].includes(String(req.query.konfirmasi || '').toLowerCase());

    await sequelize.transaction(async (t) => {
      const ada = await EventPetugas.findOne({
        where: { event_id: event.id, user_id: userId },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!ada) throw httpError(404, 'Penugasan tidak ditemukan.');

      if (modeTanpaPetugas() === 'terbuka' && !konfirmasi) {
        const jumlah = await jumlahPetugasEvent(event.id, { transaction: t });
        if (jumlah <= 1) {
          const err = httpError(
            409,
            'Ini petugas terakhir di event ini. Jika dicabut, event menjadi terbuka untuk SEMUA petugas loket. Kirim ulang dengan konfirmasi=1 jika memang itu yang diinginkan.'
          );
          err.kode = 'PETUGAS_TERAKHIR';
          throw err;
        }
      }
      const petugas = await User.findByPk(userId, { attributes: ['nama'], transaction: t });
      await ada.destroy({ transaction: t });
      await catat(
        req,
        {
          aksi: 'penugasan.cabut',
          entitas: 'event',
          entitas_id: event.id,
          ringkasan: `Mencabut penugasan petugas ${petugas ? petugas.nama : `#${userId}`} dari event "${event.nama_event}"`,
          sebelum: { petugas_id: userId },
        },
        { transaction: t }
      );
    });

    return res.status(200).json({
      success: true,
      message: 'Penugasan dicabut.',
      data: await bentukDaftar(event),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

module.exports = {
  listPetugasLoket,
  ringkasanPenugasan,
  listPetugasEvent,
  tambahPetugasEvent,
  hapusPetugasEvent,
};
