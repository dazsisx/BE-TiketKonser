// Shift kasir petugas loket: buka (kas awal) -> jual -> tutup (uang tunai dihitung vs sistem).
// Definisi angka: lihat services/shiftService.js dan migrations/20261202_shift_kasir.sql.
const { Op, fn, col, literal } = require('sequelize');
const { sequelize, ShiftKasir, User } = require('../models');
const { hitungRincian, shiftTerbukaUser, shiftWajib, bulat2 } = require('../services/shiftService');
const { parseRentang } = require('../utils/rentangWib');
const { catat, rupiah } = require('../services/auditService');

const MAKS_UANG = 1e11; // batas wajar agar tidak melebihi NUMERIC(14,2)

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
  console.error(error);
  return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.' });
};

const isPositiveInt = (v) => /^\d+$/.test(String(v)) && Number(v) > 0;

// Nominal rupiah dari body: angka (atau teks angka) >= 0, maksimal 2 desimal.
const parseUang = (nilai, nama) => {
  if (nilai === undefined || nilai === null || nilai === '' || typeof nilai === 'boolean') {
    throw httpError(400, `${nama} wajib diisi (boleh 0).`);
  }
  const n = Number(nilai);
  if (!Number.isFinite(n) || n < 0 || n > MAKS_UANG) {
    throw httpError(400, `${nama} harus berupa angka 0 sampai ${MAKS_UANG.toLocaleString('id-ID')}.`);
  }
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) throw httpError(400, `${nama} maksimal 2 angka di belakang koma.`);
  return bulat2(n);
};

const petugasInclude = [{ model: User, as: 'petugas', attributes: ['id', 'nama'] }];

const bentukShift = (shift, rincian) => {
  const data = shift.toJSON();
  return {
    id: data.id,
    user_id: data.user_id,
    petugas: data.petugas ? { id: data.petugas.id, nama: data.petugas.nama } : null,
    status: data.ditutup_pada ? 'ditutup' : 'terbuka',
    dibuka_pada: data.dibuka_pada,
    ditutup_pada: data.ditutup_pada,
    kas_awal: Number(data.kas_awal),
    kas_tunai_sistem: data.kas_tunai_sistem === null ? null : Number(data.kas_tunai_sistem),
    kas_tunai_hitung: data.kas_tunai_hitung === null ? null : Number(data.kas_tunai_hitung),
    selisih: data.selisih === null ? null : Number(data.selisih),
    catatan: data.catatan,
    hitung_otomatis: Boolean(data.hitung_otomatis),
    ...(rincian ? { rincian } : {}),
  };
};

const rincianShift = (shift, opts) => hitungRincian(shift, shift.ditutup_pada || null, opts);

// @route   GET /api/offline/shift/saat-ini
// Shift yang sedang terbuka milik petugas yang login (beserta rincian kas sementara), atau null.
const shiftSaatIni = async (req, res) => {
  try {
    const shift =
      req.user.role === 'admin_offline'
        ? await ShiftKasir.findOne({ where: { user_id: req.user.id, ditutup_pada: null }, include: petugasInclude })
        : null;
    return res.status(200).json({
      success: true,
      data: {
        shift: shift ? bentukShift(shift, await rincianShift(shift)) : null,
        shift_wajib: shiftWajib(),
      },
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   POST /api/offline/shift/buka   body: { kas_awal }
const bukaShift = async (req, res) => {
  try {
    if (req.user.role !== 'admin_offline') {
      throw httpError(403, 'Hanya petugas loket (admin_offline) yang membuka shift kasir.');
    }
    const kasAwal = parseUang(req.body.kas_awal, 'Kas awal');

    if (await shiftTerbukaUser(req.user.id)) {
      throw httpError(409, 'Anda masih punya shift yang terbuka. Tutup shift tersebut terlebih dahulu.');
    }

    let shift;
    try {
      shift = await ShiftKasir.create({ user_id: req.user.id, dibuka_pada: new Date(), kas_awal: kasAwal });
    } catch (error) {
      // Dua permintaan buka shift berbarengan: indeks unik parsial menolak yang kedua.
      if (error.name === 'SequelizeUniqueConstraintError') {
        throw httpError(409, 'Anda masih punya shift yang terbuka. Tutup shift tersebut terlebih dahulu.');
      }
      throw error;
    }
    shift = await ShiftKasir.findByPk(shift.id, { include: petugasInclude });
    return res.status(201).json({
      success: true,
      message: 'Shift dibuka.',
      data: bentukShift(shift, await rincianShift(shift)),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   POST /api/offline/shift/:id/tutup   body: { kas_tunai_hitung, catatan }
// Petugas menutup shiftnya sendiri; admin boleh menutup shift petugas (catatan wajib).
// Catatan wajib bila ada selisih.
const tutupShift = async (req, res) => {
  try {
    if (!isPositiveInt(req.params.id)) throw httpError(404, 'Shift tidak ditemukan.');
    // Uang dihitung OPSIONAL: bila kosong, sistem mencatat otomatis (hitung = sistem, selisih 0).
    const otomatis = req.body.kas_tunai_hitung === undefined || req.body.kas_tunai_hitung === null || req.body.kas_tunai_hitung === '';
    const hitungManual = otomatis ? null : parseUang(req.body.kas_tunai_hitung, 'Uang tunai yang dihitung');
    const catatanMentah = typeof req.body.catatan === 'string' ? req.body.catatan.trim() : '';
    if (catatanMentah.length > 500) throw httpError(400, 'Catatan maksimal 500 karakter.');
    const olehAdmin = req.user.role === 'admin';

    const hasil = await sequelize.transaction(async (t) => {
      const shift = await ShiftKasir.findByPk(Number(req.params.id), { transaction: t, lock: t.LOCK.UPDATE });
      if (!shift || (!olehAdmin && Number(shift.user_id) !== Number(req.user.id))) throw httpError(404, 'Shift tidak ditemukan.');
      if (shift.ditutup_pada) throw httpError(409, 'Shift ini sudah ditutup.');

      const akhir = new Date();
      const rincian = await hitungRincian(shift, akhir, { transaction: t });
      const sistem = rincian.tunai.seharusnya;
      const hitung = otomatis ? sistem : hitungManual;
      const selisih = bulat2(hitung - sistem);

      if (olehAdmin && Number(shift.user_id) !== Number(req.user.id) && catatanMentah.length < 3) {
        throw httpError(400, 'Catatan wajib diisi (min. 3 karakter) saat admin menutup shift petugas.');
      }
      if (selisih !== 0 && catatanMentah.length < 3) {
        throw httpError(400, 'Ada selisih kas. Isi catatan (min. 3 karakter) untuk menjelaskannya.');
      }
      const catatan = olehAdmin && Number(shift.user_id) !== Number(req.user.id)
        ? `[Ditutup oleh admin ${req.user.nama}] ${catatanMentah}`
        : catatanMentah || null;

      await shift.update(
        { ditutup_pada: akhir, kas_tunai_sistem: sistem, kas_tunai_hitung: hitung, selisih, catatan, hitung_otomatis: otomatis },
        { transaction: t }
      );
      // Penutupan shift menyangkut uang: selalu tercatat (siapa yang menutup, selisih kas, dan apakah ditutup admin).
      const milikLain = Number(shift.user_id) !== Number(req.user.id);
      await catat(
        req,
        {
          aksi: olehAdmin && milikLain ? 'shift.tutup_admin' : 'shift.tutup',
          entitas: 'shift',
          entitas_id: shift.id,
          ringkasan:
            `${olehAdmin && milikLain ? 'Admin menutup' : 'Menutup'} shift kasir #${shift.id} (petugas #${shift.user_id}). ` +
            `Kas sistem ${rupiah(sistem)}, kas dihitung ${rupiah(hitung)}, selisih ${selisih === 0 ? 'nol' : `${selisih < 0 ? 'KURANG' : 'LEBIH'} ${rupiah(Math.abs(selisih))}`}` +
            (otomatis ? ' (dicatat otomatis)' : ''),
          sesudah: { kas_tunai_sistem: sistem, kas_tunai_hitung: hitung, selisih },
        },
        { transaction: t }
      );
      return { shiftId: shift.id, rincian };
    });

    const shift = await ShiftKasir.findByPk(hasil.shiftId, { include: petugasInclude });
    return res.status(200).json({
      success: true,
      message:
        shift.hitung_otomatis
          ? 'Shift ditutup dan tercatat otomatis.'
          : shift.selisih === null || Number(shift.selisih) === 0
          ? 'Shift ditutup. Kas tunai sesuai.'
          : `Shift ditutup dengan selisih ${Number(shift.selisih) < 0 ? 'KURANG' : 'LEBIH'} Rp ${Math.abs(Number(shift.selisih)).toLocaleString('id-ID')}.`,
      data: bentukShift(shift, hasil.rincian),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   GET /api/offline/shift?page&limit&status=terbuka|ditutup&user_id=&dari=&sampai=
// admin_offline: shift miliknya. admin: semua petugas (user_id opsional). dari/sampai = tanggal dibuka (WIB).
const listShift = async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const status = req.query.status === undefined || req.query.status === '' ? null : String(req.query.status);
    if (status && !['terbuka', 'ditutup'].includes(status)) throw httpError(400, 'status harus terbuka atau ditutup.');
    if (req.query.user_id !== undefined && req.query.user_id !== '' && !isPositiveInt(req.query.user_id)) {
      throw httpError(400, 'user_id harus berupa angka positif.');
    }
    const { mulai, selesai } = parseRentang(req.query.dari, req.query.sampai);

    const where = {};
    if (req.user.role === 'admin_offline') where.user_id = req.user.id;
    else if (req.query.user_id) where.user_id = Number(req.query.user_id);
    if (status === 'terbuka') where.ditutup_pada = null;
    if (status === 'ditutup') where.ditutup_pada = { [Op.ne]: null };
    if (mulai || selesai) {
      where.dibuka_pada = { ...(mulai ? { [Op.gte]: mulai } : {}), ...(selesai ? { [Op.lt]: selesai } : {}) };
    }

    const [{ count, rows }, ringkasan] = await Promise.all([
      ShiftKasir.findAndCountAll({
        where,
        include: petugasInclude,
        order: [['dibuka_pada', 'DESC'], ['id', 'DESC']],
        limit,
        offset: (page - 1) * limit,
      }),
      ShiftKasir.findOne({
        where,
        attributes: [
          [fn('COUNT', col('id')), 'jumlah'],
          [literal('COUNT(*) FILTER (WHERE ditutup_pada IS NULL)'), 'terbuka'],
          [literal('COUNT(*) FILTER (WHERE selisih <> 0)'), 'jumlah_selisih'],
          [literal('COUNT(*) FILTER (WHERE hitung_otomatis)'), 'jumlah_otomatis'],
          [literal('COALESCE(SUM(selisih) FILTER (WHERE selisih < 0), 0)'), 'total_kurang'],
          [literal('COALESCE(SUM(selisih) FILTER (WHERE selisih > 0), 0)'), 'total_lebih'],
        ],
        raw: true,
      }),
    ]);

    return res.status(200).json({
      success: true,
      total: count,
      page,
      limit,
      total_halaman: Math.max(Math.ceil(count / limit), 1),
      ringkasan: {
        jumlah_shift: Number(ringkasan.jumlah),
        shift_terbuka: Number(ringkasan.terbuka),
        shift_berselisih: Number(ringkasan.jumlah_selisih),
        shift_otomatis: Number(ringkasan.jumlah_otomatis),
        total_kurang: Number(ringkasan.total_kurang),
        total_lebih: Number(ringkasan.total_lebih),
      },
      data: rows.map((row) => bentukShift(row)),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// @route   GET /api/offline/shift/:id
// Detail + rincian kas. Untuk shift tertutup, angka resmi = yang tersimpan saat ditutup; `selisih_setelah_tutup`
// hanya muncul bila perhitungan ulang berbeda (mis. transaksi yang masih berjalan saat shift ditutup).
const detailShift = async (req, res) => {
  try {
    if (!isPositiveInt(req.params.id)) throw httpError(404, 'Shift tidak ditemukan.');
    const shift = await ShiftKasir.findByPk(Number(req.params.id), { include: petugasInclude });
    if (!shift || (req.user.role === 'admin_offline' && Number(shift.user_id) !== Number(req.user.id))) {
      throw httpError(404, 'Shift tidak ditemukan.');
    }
    const rincian = await rincianShift(shift);
    const data = bentukShift(shift, rincian);
    if (shift.ditutup_pada) {
      const beda = bulat2(rincian.tunai.seharusnya - Number(shift.kas_tunai_sistem));
      if (beda !== 0) data.perbedaan_hitung_ulang = beda;
    }
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return handleError(res, error);
  }
};

module.exports = { shiftSaatIni, bukaShift, tutupShift, listShift, detailShift };
