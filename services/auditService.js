// services/auditService.js
// Satu-satunya tempat catatan audit ditulis. Tabel audit_log bersifat append-only (trigger di database).
//
// Dua cara pakai:
//   * catat(...)      — DALAM transaksi aksi yang dicatat (kirim { transaction }). Gagal mencatat = aksi ikut dibatalkan,
//                       jadi aksi sensitif (uang, harga, kuota, akun) tidak pernah terjadi tanpa jejak.
//   * catatAman(...)  — di luar transaksi (mis. login). Gagal mencatat hanya ditulis ke log server, tidak menggagalkan aksi.
const { AuditLog } = require('../models');

const potong = (nilai, maks) => (nilai === undefined || nilai === null ? null : String(nilai).slice(0, maks));

// `sumber` = req Express (memuat .user dan .ip), objek { user }, atau null untuk aksi sistem (mis. webhook).
const dataPelaku = (sumber) => {
  const user = (sumber && sumber.user) || null;
  return {
    user_id: user ? user.id : null,
    user_nama: user ? potong(user.nama, 100) : 'Sistem',
    user_role: user ? potong(user.role, 20) : null,
    ip: sumber && sumber.ip ? potong(sumber.ip, 64) : null,
    user_agent: sumber && typeof sumber.get === 'function' ? potong(sumber.get('user-agent'), 255) : null,
  };
};

/**
 * @param sumber  req / { user } / null
 * @param entri   { aksi, entitas, entitas_id?, ringkasan, sebelum?, sesudah? }
 * @param opsi    { transaction }
 */
const catat = (sumber, entri, { transaction } = {}) => {
  if (!entri || !entri.aksi || !entri.entitas || !entri.ringkasan) {
    throw new Error('Catatan audit wajib punya aksi, entitas, dan ringkasan.');
  }
  return AuditLog.create(
    {
      ...dataPelaku(sumber),
      aksi: potong(entri.aksi, 60),
      entitas: potong(entri.entitas, 40),
      entitas_id: Number.isInteger(Number(entri.entitas_id)) && entri.entitas_id !== null ? Number(entri.entitas_id) : null,
      ringkasan: String(entri.ringkasan).slice(0, 1000),
      sebelum: entri.sebelum ?? null,
      sesudah: entri.sesudah ?? null,
    },
    { transaction }
  );
};

const catatAman = async (sumber, entri, opsi) => {
  try {
    return await catat(sumber, entri, opsi);
  } catch (error) {
    console.error('Catatan audit gagal ditulis:', error.message);
    return null;
  }
};

// ----- bantu membandingkan data sebelum/sesudah -----

const normal = (v) => {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString();
  return v;
};

const samaNilai = (a, b) => {
  const x = normal(a);
  const y = normal(b);
  if (x === null || y === null) return x === y;
  if (typeof x !== 'object' && typeof y !== 'object' && x !== '' && y !== '' && Number.isFinite(Number(x)) && Number.isFinite(Number(y))) {
    return Number(x) === Number(y);
  }
  return String(x) === String(y);
};

/**
 * Bandingkan `lama` dan `baru` pada daftar `fields`. Mengembalikan { sebelum, sesudah } berisi HANYA field yang berubah,
 * atau null kalau tidak ada yang berubah. Nilai Date jadi ISO string, DECIMAL (string) dibandingkan sebagai angka.
 */
const bedaField = (lama, baru, fields) => {
  const sebelum = {};
  const sesudah = {};
  for (const f of fields) {
    if (!samaNilai(lama[f], baru[f])) {
      sebelum[f] = normal(lama[f]);
      sesudah[f] = normal(baru[f]);
    }
  }
  return Object.keys(sesudah).length ? { sebelum, sesudah } : null;
};

const rupiah = (n) => `Rp ${Math.round(Number(n || 0)).toLocaleString('id-ID')}`;

module.exports = { catat, catatAman, bedaField, rupiah, dataPelaku };
