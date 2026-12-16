// Manajemen akun oleh admin utama: daftar akun (pelanggan, petugas loket, admin), buat/ubah petugas loket,
// nonaktifkan/aktifkan akun, dan reset password petugas. Semua aksi tulis dicatat di audit_log dalam transaksi yang sama.
//
// Batasan yang disengaja:
//   * Akun yang dibuat dari aplikasi hanya berperan admin_offline. Akun admin dibuat lewat scripts/createAdmin.js (di server).
//   * Akun admin tidak bisa dinonaktifkan dari aplikasi, dan admin tidak bisa menonaktifkan dirinya sendiri.
//   * Petugas dengan shift kasir yang masih terbuka tidak bisa dinonaktifkan (tutup shift dulu agar rekonsiliasi kas tidak menggantung).
const crypto = require('crypto');
const { Op, fn, col, where: sqlWhere } = require('sequelize');
const { sequelize, User, Pesanan, ShiftKasir, EventPetugas } = require('../models');
const { catat } = require('../services/auditService');

const ROLE_FILTER = { petugas: 'admin_offline', gate: 'petugas_gate', pelanggan: 'pelanggan', admin: 'admin' };
// Role staf yang boleh dibuat/diubah dari aplikasi: kasir loket dan petugas gerbang.
const ROLE_STAF = ['admin_offline', 'petugas_gate'];

const httpError = (status, message) => {
  const err = new Error(message);
  err.status = status;
  return err;
};

const handleError = (res, error) => {
  if (error.status) return res.status(error.status).json({ success: false, message: error.message });
  if (error.name === 'SequelizeValidationError') {
    return res.status(400).json({ success: false, message: error.errors.map((e) => e.message).join(', ') });
  }
  if (error.name === 'SequelizeUniqueConstraintError') {
    return res.status(409).json({ success: false, message: 'Email sudah terdaftar.' });
  }
  console.error(error);
  return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.' });
};

const isPositiveInt = (v) => /^\d+$/.test(String(v)) && Number(v) > 0;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;

// 12 karakter tanpa huruf/angka yang mudah tertukar (0/O, 1/l/I). crypto.randomInt = acak yang aman.
const HURUF = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const buatPasswordSementara = () => Array.from({ length: 12 }, () => HURUF[crypto.randomInt(HURUF.length)]).join('');

const cekPassword = (password) => {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > 100) {
    throw httpError(400, `Password minimal ${MIN_PASSWORD} karakter.`);
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw httpError(400, 'Password harus memuat huruf dan angka.');
  }
};

const emailAda = (email, { exceptId, transaction } = {}) =>
  User.findOne({
    where: {
      [Op.and]: [
        sqlWhere(fn('lower', col('email')), email),
        ...(exceptId ? [{ id: { [Op.ne]: exceptId } }] : []),
      ],
    },
    attributes: ['id'],
    transaction,
  });

const bentukAkun = (user, extra = {}) => ({
  id: user.id,
  nama: user.nama,
  email: user.email,
  no_telepon: user.no_telepon,
  role: user.role,
  aktif: user.aktif,
  terakhir_login_pada: user.terakhir_login_pada,
  dibuat_pada: user.createdAt,
  ...extra,
});

const cariAkun = async (id, opts = {}) => {
  if (!isPositiveInt(id)) throw httpError(404, 'Akun tidak ditemukan.');
  const user = await User.findByPk(Number(id), { attributes: { exclude: ['password'] }, ...opts });
  if (!user) throw httpError(404, 'Akun tidak ditemukan.');
  return user;
};

// Angka ringkas per akun pada halaman yang sedang tampil (satu query per jenis, bukan per baris).
const statistikAkun = async (users) => {
  const ids = users.map((u) => u.id);
  const peta = new Map(ids.map((id) => [id, {}]));
  if (!ids.length) return peta;

  // Kolom id/FK di database bisa bertipe BIGINT (pg mengembalikannya sebagai teks "5"), jadi kunci selalu dinormalkan
  // ke angka, dan baris yang tidak dikenali dilewati, bukan membuat seluruh daftar akun gagal.
  const isi = (id, nilai) => {
    const baris = peta.get(Number(id));
    if (baris) Object.assign(baris, nilai);
  };

  const pesanan = await Pesanan.findAll({
    where: { user_id: ids },
    attributes: [
      'user_id',
      [fn('COUNT', col('id')), 'jumlah'],
      [sequelize.literal("COALESCE(SUM(total_harga) FILTER (WHERE status_bayar = 'lunas' AND dibatalkan_pada IS NULL), 0)"), 'belanja'],
    ],
    group: ['user_id'],
    raw: true,
  });
  for (const r of pesanan) isi(r.user_id, { jumlah_pesanan: Number(r.jumlah), total_belanja: Number(r.belanja) });

  const offline = await Pesanan.findAll({
    where: { dibuat_oleh: ids, order_type: 'offline' },
    attributes: ['dibuat_oleh', [fn('COUNT', col('id')), 'jumlah']],
    group: ['dibuat_oleh'],
    raw: true,
  });
  for (const r of offline) isi(r.dibuat_oleh, { jumlah_transaksi_offline: Number(r.jumlah) });

  const shift = await ShiftKasir.findAll({ where: { user_id: ids, ditutup_pada: null }, attributes: ['user_id', 'id'], raw: true });
  for (const r of shift) isi(r.user_id, { shift_terbuka_id: Number(r.id) });

  const tugas = await EventPetugas.findAll({
    where: { user_id: ids },
    attributes: ['user_id', [fn('COUNT', col('id')), 'jumlah']],
    group: ['user_id'],
    raw: true,
  });
  for (const r of tugas) isi(r.user_id, { jumlah_event_ditugaskan: Number(r.jumlah) });

  return peta;
};

// @route   GET /api/admin/akun?role=petugas|pelanggan|admin&status=aktif|nonaktif&q=&page=&limit=
const listAkun = async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);

    const kondisi = [];
    if (req.query.role !== undefined && req.query.role !== '' && req.query.role !== 'semua') {
      const role = ROLE_FILTER[req.query.role];
      if (!role) throw httpError(400, `role harus salah satu dari: ${Object.keys(ROLE_FILTER).join(', ')}, semua.`);
      kondisi.push({ role });
    }
    if (req.query.status !== undefined && req.query.status !== '') {
      if (!['aktif', 'nonaktif'].includes(req.query.status)) throw httpError(400, 'status harus aktif atau nonaktif.');
      kondisi.push({ aktif: req.query.status === 'aktif' });
    }
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    if (q) {
      const pola = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      kondisi.push({
        [Op.or]: [{ nama: { [Op.iLike]: pola } }, { email: { [Op.iLike]: pola } }, { no_telepon: { [Op.iLike]: pola } }],
      });
    }

    const { count, rows } = await User.findAndCountAll({
      where: { [Op.and]: kondisi },
      attributes: { exclude: ['password'] },
      order: [['created_at', 'DESC'], ['id', 'DESC']],
      limit,
      offset: (page - 1) * limit,
    });
    const statistik = await statistikAkun(rows);

    const [[ringkasan]] = await sequelize.query(
      `SELECT COUNT(*) FILTER (WHERE role = 'pelanggan')::int                      AS pelanggan,
              COUNT(*) FILTER (WHERE role = 'admin_offline' AND aktif)::int        AS petugas_aktif,
              COUNT(*) FILTER (WHERE role = 'admin_offline' AND NOT aktif)::int    AS petugas_nonaktif,
              COUNT(*) FILTER (WHERE role = 'petugas_gate' AND aktif)::int         AS gate_aktif,
              COUNT(*) FILTER (WHERE role = 'petugas_gate' AND NOT aktif)::int     AS gate_nonaktif,
              COUNT(*) FILTER (WHERE role = 'admin')::int                          AS admin
         FROM users`
    );

    return res.status(200).json({
      success: true,
      total: count,
      page,
      limit,
      total_halaman: Math.max(Math.ceil(count / limit), 1),
      ringkasan,
      data: rows.map((u) => bentukAkun(u, statistik.get(u.id))),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   GET /api/admin/akun/:id
const detailAkun = async (req, res) => {
  try {
    const user = await cariAkun(req.params.id);
    const statistik = await statistikAkun([user]);
    return res.status(200).json({ success: true, data: bentukAkun(user, statistik.get(user.id)) });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   POST /api/admin/akun   body: { nama, email, no_telepon?, password? }
// Membuat petugas loket (admin_offline, default) atau petugas gerbang (petugas_gate, body.role). Tanpa password -> dibuatkan password sementara (ditampilkan SEKALI di respons ini).
const buatAkunPetugas = async (req, res) => {
  try {
    const body = req.body || {};
    const nama = typeof body.nama === 'string' ? body.nama.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const telepon = typeof body.no_telepon === 'string' && body.no_telepon.trim() ? body.no_telepon.trim() : null;
    const role = body.role === undefined || body.role === null || body.role === '' ? 'admin_offline' : body.role;
    if (!ROLE_STAF.includes(role)) throw httpError(400, 'Role harus admin_offline atau petugas_gate.');
    const labelRole = role === 'petugas_gate' ? 'petugas gate' : 'petugas loket';

    if (nama.length < 2 || nama.length > 100) throw httpError(400, 'Nama harus 2-100 karakter.');
    if (!EMAIL_RE.test(email) || email.length > 150) throw httpError(400, 'Format email tidak valid.');
    if (telepon && !/^[0-9+\-\s]{6,20}$/.test(telepon)) throw httpError(400, 'Format nomor telepon tidak valid.');

    const diberi = body.password !== undefined && body.password !== null && body.password !== '';
    if (diberi) cekPassword(body.password);
    const password = diberi ? body.password : buatPasswordSementara();

    const user = await sequelize.transaction(async (t) => {
      if (await emailAda(email, { transaction: t })) throw httpError(409, 'Email sudah terdaftar.');
      const baru = await User.create({ nama, email, no_telepon: telepon, password, role }, { transaction: t });
      await catat(
        req,
        {
          aksi: 'akun.buat',
          entitas: 'akun',
          entitas_id: baru.id,
          ringkasan: `Membuat akun ${labelRole} ${nama} (${email})`,
          sesudah: { nama, email, role },
        },
        { transaction: t }
      );
      return baru;
    });

    return res.status(201).json({
      success: true,
      message: 'Akun petugas dibuat.',
      data: bentukAkun(user),
      // Hanya ada bila password dibuatkan sistem. Tidak disimpan dalam bentuk terbaca di mana pun.
      ...(diberi ? {} : { password_sementara: password }),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   PATCH /api/admin/akun/:id   body: { nama?, email?, no_telepon? }   (hanya petugas loket)
const ubahAkunPetugas = async (req, res) => {
  try {
    const body = req.body || {};
    const user = await sequelize.transaction(async (t) => {
      const akun = await cariAkun(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
      if (!ROLE_STAF.includes(akun.role)) throw httpError(400, 'Hanya akun petugas (loket/gate) yang bisa diubah dari sini.');

      const sebelum = { nama: akun.nama, email: akun.email, no_telepon: akun.no_telepon };
      const nilai = {};
      if (body.nama !== undefined) {
        const nama = typeof body.nama === 'string' ? body.nama.trim() : '';
        if (nama.length < 2 || nama.length > 100) throw httpError(400, 'Nama harus 2-100 karakter.');
        nilai.nama = nama;
      }
      if (body.email !== undefined) {
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        if (!EMAIL_RE.test(email) || email.length > 150) throw httpError(400, 'Format email tidak valid.');
        if (email !== akun.email.toLowerCase() && (await emailAda(email, { exceptId: akun.id, transaction: t }))) {
          throw httpError(409, 'Email sudah terdaftar.');
        }
        nilai.email = email;
      }
      if (body.no_telepon !== undefined) {
        const telepon = typeof body.no_telepon === 'string' ? body.no_telepon.trim() : '';
        if (telepon && !/^[0-9+\-\s]{6,20}$/.test(telepon)) throw httpError(400, 'Format nomor telepon tidak valid.');
        nilai.no_telepon = telepon || null;
      }

      const beda = Object.keys(nilai).filter((k) => String(nilai[k] ?? '') !== String(sebelum[k] ?? ''));
      if (!beda.length) return akun;

      await akun.update(nilai, { transaction: t });
      // Email diganti = identitas login berubah: cabut sesi lama.
      if (beda.includes('email')) await akun.update({ token_valid_sejak: new Date() }, { transaction: t, hooks: false });
      await catat(
        req,
        {
          aksi: 'akun.ubah',
          entitas: 'akun',
          entitas_id: akun.id,
          ringkasan: `Mengubah data akun petugas ${sebelum.nama}: ${beda.join(', ')}`,
          sebelum: Object.fromEntries(beda.map((k) => [k, sebelum[k]])),
          sesudah: Object.fromEntries(beda.map((k) => [k, nilai[k]])),
        },
        { transaction: t }
      );
      return akun;
    });
    return res.status(200).json({ success: true, message: 'Akun diperbarui.', data: bentukAkun(user) });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   POST /api/admin/akun/:id/nonaktifkan   body: { alasan }
const nonaktifkanAkun = async (req, res) => {
  try {
    const alasan = typeof (req.body || {}).alasan === 'string' ? req.body.alasan.trim() : '';
    if (alasan.length < 3 || alasan.length > 200) throw httpError(400, 'Alasan wajib diisi (3-200 karakter).');

    const user = await sequelize.transaction(async (t) => {
      const akun = await cariAkun(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
      if (akun.id === req.user.id) throw httpError(400, 'Anda tidak bisa menonaktifkan akun Anda sendiri.');
      if (akun.role === 'admin') throw httpError(400, 'Akun admin tidak bisa dinonaktifkan dari aplikasi.');
      if (!akun.aktif) throw httpError(409, 'Akun ini sudah nonaktif.');

      if (akun.role === 'admin_offline') {
        const shift = await ShiftKasir.findOne({ where: { user_id: akun.id, ditutup_pada: null }, transaction: t });
        if (shift) {
          throw httpError(
            409,
            `Petugas ini masih punya shift kasir yang terbuka (#${shift.id}). Tutup shift tersebut dulu di menu Shift Kasir, lalu nonaktifkan akunnya.`
          );
        }
      }

      // token_valid_sejak: sesi yang sedang berjalan ikut tidak berlaku
      await akun.update({ aktif: false, token_valid_sejak: new Date() }, { transaction: t, hooks: false });
      await catat(
        req,
        {
          aksi: 'akun.nonaktifkan',
          entitas: 'akun',
          entitas_id: akun.id,
          ringkasan: `Menonaktifkan akun ${akun.nama} (${akun.email}, ${akun.role}). Alasan: ${alasan}`,
          sebelum: { aktif: true },
          sesudah: { aktif: false },
        },
        { transaction: t }
      );
      return akun;
    });
    return res.status(200).json({ success: true, message: 'Akun dinonaktifkan.', data: bentukAkun(user) });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   POST /api/admin/akun/:id/aktifkan
const aktifkanAkun = async (req, res) => {
  try {
    const user = await sequelize.transaction(async (t) => {
      const akun = await cariAkun(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
      if (akun.aktif) throw httpError(409, 'Akun ini sudah aktif.');
      await akun.update({ aktif: true }, { transaction: t, hooks: false });
      await catat(
        req,
        {
          aksi: 'akun.aktifkan',
          entitas: 'akun',
          entitas_id: akun.id,
          ringkasan: `Mengaktifkan kembali akun ${akun.nama} (${akun.email}, ${akun.role})`,
          sebelum: { aktif: false },
          sesudah: { aktif: true },
        },
        { transaction: t }
      );
      return akun;
    });
    return res.status(200).json({ success: true, message: 'Akun diaktifkan.', data: bentukAkun(user) });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   POST /api/admin/akun/:id/reset-password   body: { password? }   (hanya petugas loket)
// Tanpa password -> dibuatkan password sementara (ditampilkan SEKALI). Semua sesi lama petugas itu langsung tidak berlaku.
const resetPasswordPetugas = async (req, res) => {
  try {
    const body = req.body || {};
    const diberi = body.password !== undefined && body.password !== null && body.password !== '';
    if (diberi) cekPassword(body.password);
    const password = diberi ? body.password : buatPasswordSementara();

    const user = await sequelize.transaction(async (t) => {
      const akun = await cariAkun(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
      if (!ROLE_STAF.includes(akun.role)) {
        throw httpError(400, 'Reset password dari sini hanya untuk petugas loket/gate. Pelanggan memakai fitur "Lupa kata sandi".');
      }
      await akun.update({ password, token_valid_sejak: new Date() }, { transaction: t });
      await catat(
        req,
        {
          aksi: 'akun.reset_password',
          entitas: 'akun',
          entitas_id: akun.id,
          ringkasan: `Mereset password akun petugas ${akun.nama} (${akun.email}); sesi lama dicabut`,
        },
        { transaction: t }
      );
      return akun;
    });

    return res.status(200).json({
      success: true,
      message: 'Password direset. Semua sesi lama petugas ini sudah dicabut.',
      data: bentukAkun(user),
      ...(diberi ? {} : { password_sementara: password }),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

module.exports = {
  listAkun,
  detailAkun,
  buatAkunPetugas,
  ubahAkunPetugas,
  nonaktifkanAkun,
  aktifkanAkun,
  resetPasswordPetugas,
};
