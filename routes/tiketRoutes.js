const express = require('express');
const router = express.Router();
const { validasiTiket } = require('../controllers/tiketController');
const { protect, authorize, ROLES } = require('../middleware/authMiddleware');

// Pemindaian tiket: hanya petugas gerbang (petugas_gate). Admin dan kasir loket tidak memindai.
router.post('/validasi', protect, authorize(ROLES.PETUGAS_GATE), validasiTiket);

module.exports = router;