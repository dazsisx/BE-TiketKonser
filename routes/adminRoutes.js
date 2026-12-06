const express = require('express');
const router = express.Router();
const {
  listAkun,
  detailAkun,
  buatAkunPetugas,
  ubahAkunPetugas,
  nonaktifkanAkun,
  aktifkanAkun,
  resetPasswordPetugas,
} = require('../controllers/akunController');
const { listAudit } = require('../controllers/auditController');
const { getLaporanPenjualan, unduhLaporanPenjualanCsv } = require('../controllers/laporanPenjualanController');
const { protect, adminOnly } = require('../middleware/authMiddleware');

// Semua rute di sini khusus admin utama. Role dibaca dari database (lewat `protect`), bukan dari isi token.
router.use(protect, adminOnly);

// Manajemen akun
router.get('/akun', listAkun);
router.post('/akun', buatAkunPetugas);
router.get('/akun/:id', detailAkun);
router.patch('/akun/:id', ubahAkunPetugas);
router.post('/akun/:id/nonaktifkan', nonaktifkanAkun);
router.post('/akun/:id/aktifkan', aktifkanAkun);
router.post('/akun/:id/reset-password', resetPasswordPetugas);

// Catatan audit
router.get('/audit', listAudit);

// Laporan penjualan semua kanal ('/laporan/csv' harus sebelum rute dinamis bila ada)
router.get('/laporan', getLaporanPenjualan);
router.get('/laporan/csv', unduhLaporanPenjualanCsv);

module.exports = router;
