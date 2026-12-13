// routes/notifikasiRoutes.js
const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/authMiddleware');
const notifikasiController = require('../controllers/notifikasiController');

// Semua routes butuh autentikasi
router.use(protect);

// GET /api/notifikasi - Ambil daftar notifikasi
router.get('/', notifikasiController.getNotifikasi);

// GET /api/notifikasi/count - Hitung notifikasi belum dibaca
router.get('/count', notifikasiController.countBelumDibaca);

// GET /api/notifikasi/stream - Pembaruan notifikasi real-time per pengguna
router.get('/stream', notifikasiController.stream);

// PUT /api/notifikasi/baca-semua - Tandai semua sebagai sudah dibaca
router.put('/baca-semua', notifikasiController.tandaiSemuaDibaca);

// PUT /api/notifikasi/:id/baca - Tandai satu notifikasi sebagai sudah dibaca
router.put('/:id/baca', notifikasiController.tandaiDibaca);

module.exports = router;
