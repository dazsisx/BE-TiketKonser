// Daftar catatan audit (khusus admin). Hanya baca: tabel audit_log append-only.
const { Op } = require('sequelize');
const { AuditLog } = require('../models');
const { parseRentang, escapeLike } = require('../utils/rentangWib');

const isPositiveInt = (v) => /^\d+$/.test(String(v)) && Number(v) > 0;

// @route   GET /api/admin/audit?page=&limit=&entitas=&aksi=&user_id=&entitas_id=&dari=&sampai=&q=
// dari/sampai = YYYY-MM-DD menurut WIB (inklusif). aksi boleh persis ("pesanan.refund") atau awalan ("pesanan.").
const listAudit = async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);

    for (const nama of ['user_id', 'entitas_id']) {
      const v = req.query[nama];
      if (v !== undefined && v !== '' && !isPositiveInt(v)) {
        return res.status(400).json({ success: false, message: `${nama} harus berupa angka positif.` });
      }
    }
    const { mulai, selesai } = parseRentang(req.query.dari, req.query.sampai);

    const kondisi = [];
    if (req.query.entitas) kondisi.push({ entitas: String(req.query.entitas).slice(0, 40) });
    if (req.query.aksi) {
      const aksi = String(req.query.aksi).slice(0, 60);
      kondisi.push(aksi.endsWith('.') ? { aksi: { [Op.like]: `${escapeLike(aksi)}%` } } : { aksi });
    }
    if (req.query.user_id) kondisi.push({ user_id: Number(req.query.user_id) });
    if (req.query.entitas_id) kondisi.push({ entitas_id: Number(req.query.entitas_id) });
    if (mulai || selesai) {
      kondisi.push({
        waktu: { ...(mulai ? { [Op.gte]: mulai } : {}), ...(selesai ? { [Op.lt]: selesai } : {}) },
      });
    }
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    if (q) {
      const pola = `%${escapeLike(q)}%`;
      kondisi.push({ [Op.or]: [{ ringkasan: { [Op.iLike]: pola } }, { user_nama: { [Op.iLike]: pola } }] });
    }

    const { count, rows } = await AuditLog.findAndCountAll({
      where: { [Op.and]: kondisi },
      order: [['waktu', 'DESC'], ['id', 'DESC']],
      limit,
      offset: (page - 1) * limit,
    });

    return res.status(200).json({
      success: true,
      total: count,
      page,
      limit,
      total_halaman: Math.max(Math.ceil(count / limit), 1),
      data: rows.map((r) => ({ ...r.toJSON(), id: Number(r.id) })),
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, message: error.message });
    console.error(error);
    return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.' });
  }
};

module.exports = { listAudit };
