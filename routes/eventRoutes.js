const express = require('express');
const router = express.Router();
const {
  getAllEvent,
  getEventById,
  createEvent,
  updateEvent,
  deleteEvent,
  tutupEvent,
  bukaEvent,
} = require('../controllers/eventController');
const {
  getKategoriEvent,
  buatKategoriEvent,
  ubahKategoriEvent,
  hapusKategoriEvent,
} = require('../controllers/kategoriEventController');
const { protect, adminOnly } = require('../middleware/authMiddleware');
const { upload, uploadToCloudinary, handleUploadError } = require('../middleware/uploadMiddleware');

// GET /api/event/kategori     — daftar kategori + jumlah acara (publik; harus sebelum /:id)
router.get('/kategori', getKategoriEvent);

// POST/PUT/DELETE /api/event/kategori[/:id] — CRUD kategori event (admin). DELETE ?alihkan=<id|none> memindahkan acara yang memakainya.
router.post('/kategori', protect, adminOnly, buatKategoriEvent);
router.put('/kategori/:id', protect, adminOnly, ubahKategoriEvent);
router.delete('/kategori/:id', protect, adminOnly, hapusKategoriEvent);

// GET /api/event              — semua event (publik)
router.get('/', getAllEvent);

// GET /api/event/:id          — detail event (publik)
router.get('/:id', getEventById);

// POST /api/event             — tambah event (admin)
router.post('/', protect, adminOnly, upload.single('poster'), handleUploadError, uploadToCloudinary, createEvent);

// PUT /api/event/:id          — update event (admin)
router.put('/:id', protect, adminOnly, upload.single('poster'), handleUploadError, uploadToCloudinary, updateEvent);

// DELETE /api/event/:id       — hapus event (admin)
router.delete('/:id', protect, adminOnly, deleteEvent);

// PATCH /api/event/:id/tutup  — tutup penjualan tiket (admin)
router.patch('/:id/tutup', protect, adminOnly, tutupEvent);

// PATCH /api/event/:id/buka   — buka kembali penjualan tiket (admin)
router.patch('/:id/buka', protect, adminOnly, bukaEvent);

module.exports = router;
