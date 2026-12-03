// Aturan akses petugas loket (admin_offline) ke event. Satu-satunya tempat aturan ini ditulis,
// dipakai oleh offlineController, laporanController, shiftController, dan penugasanController.
//
//   * admin             : semua event.
//   * admin_offline     : hanya event yang ditugaskan kepadanya (tabel event_petugas).
//   * event TANPA petugas satu pun: terbuka untuk semua admin_offline (default, kompatibel dengan perilaku lama).
//     Set OFFLINE_EVENT_TANPA_PETUGAS=tertutup agar event tanpa petugas tidak bisa dijual siapa pun
//     (admin tetap bisa).
const { literal } = require('sequelize');
const { sequelize, EventPetugas } = require('../models');

const ROLE_ADMIN = 'admin';
const ROLE_PETUGAS = 'admin_offline';

const httpError = (status, message) => {
  const err = new Error(message);
  err.status = status;
  return err;
};

// Dibaca setiap dipanggil (bukan sekali saat load) supaya mudah diuji dan diubah lewat env tanpa kode.
const modeTanpaPetugas = () =>
  String(process.env.OFFLINE_EVENT_TANPA_PETUGAS || 'terbuka').trim().toLowerCase() === 'tertutup'
    ? 'tertutup'
    : 'terbuka';

const perluDibatasi = (user) => user.role !== ROLE_ADMIN;

/**
 * Potongan SQL (boolean) "petugas ini boleh mengakses event di kolom `kolomEvent`".
 * `userSql` HARUS berupa angka atau placeholder (mis. ":akses_user"), tidak pernah teks dari pengguna.
 */
const predikatAkses = (kolomEvent, userSql) => {
  const ditugaskan = `EXISTS (SELECT 1 FROM event_petugas ep WHERE ep.event_id = ${kolomEvent} AND ep.user_id = ${userSql})`;
  if (modeTanpaPetugas() === 'tertutup') return `(${ditugaskan})`;
  return `(${ditugaskan} OR NOT EXISTS (SELECT 1 FROM event_petugas ep0 WHERE ep0.event_id = ${kolomEvent}))`;
};

const userIdAman = (user) => {
  const id = Number(user.id);
  if (!Number.isInteger(id) || id <= 0) throw new Error('ID user tidak valid.');
  return id;
};

/**
 * Untuk dipakai di `where` Sequelize: `[Op.and]: [ ...whereAkses(user, '"Pesanan"."event_id"') ]`.
 * Admin → array kosong (tanpa batasan).
 */
const whereAkses = (user, kolomEvent) =>
  perluDibatasi(user) ? [literal(predikatAkses(kolomEvent, userIdAman(user)))] : [];

/** Apakah user boleh menjual/melihat event ini? Dipakai di dalam transaksi jual. */
const bolehAksesEvent = async (user, eventId, { transaction } = {}) => {
  if (!perluDibatasi(user)) return true;
  const [rows] = await sequelize.query(
    `SELECT ${predikatAkses(':event_id', ':akses_user')} AS boleh`,
    {
      replacements: { event_id: Number(eventId), akses_user: userIdAman(user) },
      transaction,
    }
  );
  return rows[0]?.boleh === true;
};

const assertBolehAksesEvent = async (user, eventId, opts = {}) => {
  if (!(await bolehAksesEvent(user, eventId, opts))) {
    throw httpError(403, 'Anda tidak ditugaskan pada event ini. Hubungi admin untuk penugasan.');
  }
};

/** Jumlah petugas yang ditugaskan pada event. */
const jumlahPetugasEvent = (eventId, { transaction } = {}) =>
  EventPetugas.count({ where: { event_id: eventId }, transaction });

module.exports = {
  ROLE_ADMIN,
  ROLE_PETUGAS,
  modeTanpaPetugas,
  predikatAkses,
  whereAkses,
  bolehAksesEvent,
  assertBolehAksesEvent,
  jumlahPetugasEvent,
  httpError,
};
