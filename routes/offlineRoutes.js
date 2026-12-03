const express = require('express');
const router = express.Router();
const {
  jualOffline,
  getRiwayatOffline,
  getEventLoket,
  getDetailOffline,
  cekStatusOffline,
  batalkanOffline,
  getDashboardOffline,
} = require('../controllers/offlineController');
const { getLaporanOffline, unduhLaporanCsv } = require('../controllers/laporanController');
const {
  shiftSaatIni,
  bukaShift,
  tutupShift,
  listShift,
  detailShift,
} = require('../controllers/shiftController');
const {
  listPetugasLoket,
  ringkasanPenugasan,
  listPetugasEvent,
  tambahPetugasEvent,
  hapusPetugasEvent,
} = require('../controllers/penugasanController');
const { protect, authorize, adminOnly, ROLES } = require('../middleware/authMiddleware');

router.use(protect, authorize(ROLES.ADMIN, ROLES.ADMIN_OFFLINE));

router.get('/dashboard', getDashboardOffline);
router.get('/event', getEventLoket);
router.post('/pesanan', jualOffline);
router.get('/pesanan', getRiwayatOffline);
router.get('/pesanan/:id', getDetailOffline);
router.get('/pesanan/:id/status', cekStatusOffline);
router.post('/pesanan/:id/batal', batalkanOffline);

// Laporan agregasi (admin_offline: milik sendiri; admin: semua + filter petugas)
router.get('/laporan', getLaporanOffline);
router.get('/laporan/csv', unduhLaporanCsv);

// Shift kasir ('/shift/saat-ini' harus sebelum '/shift/:id')
router.get('/shift/saat-ini', shiftSaatIni);
router.post('/shift/buka', bukaShift);
router.get('/shift', listShift);
router.get('/shift/:id', detailShift);
router.post('/shift/:id/tutup', tutupShift);

// Penugasan petugas ke event (khusus admin)
router.get('/petugas', adminOnly, listPetugasLoket);
router.get('/penugasan', adminOnly, ringkasanPenugasan);
router.get('/event/:id/petugas', adminOnly, listPetugasEvent);
router.post('/event/:id/petugas', adminOnly, tambahPetugasEvent);
router.delete('/event/:id/petugas/:userId', adminOnly, hapusPetugasEvent);

module.exports = router;
