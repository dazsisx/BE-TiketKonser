const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { UPLOAD_ROOT, toPublicPath } = require('../utils/uploadPaths');
const { uploadBuffer, usesLocalDisk } = require('../utils/supabaseStorage');

// Nama folder tujuan berdasarkan base URL route (di bucket Supabase, atau di be/uploads bila UPLOAD_DRIVER=local)
const getFolderName = (req) => {
  if (req.baseUrl.includes('artis')) return 'artis';
  if (req.baseUrl.includes('event')) return 'event';
  if (req.baseUrl.includes('pesanan')) return 'bukti_bayar';
  return 'lainnya';
};

// File ditahan di memori lalu diunggah ke Supabase Storage oleh uploadToStorage (tidak menulis ke disk server)
const storage = multer.memoryStorage();

// Filter hanya file gambar
const fileFilter = (req, file, cb) => {
  const allowedTypes = /jpeg|jpg|png|gif|webp/;
  const isExtValid = allowedTypes.test(file.originalname.toLowerCase());
  const isMimeValid = allowedTypes.test(file.mimetype);

  if (isExtValid && isMimeValid) {
    cb(null, true);
  } else {
    cb(new Error('Hanya file gambar yang diizinkan (jpeg, jpg, png, gif, webp)'), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024, // Maksimal 5MB
  },
});

const avatarUpload = multer({
  storage: multer.memoryStorage(),
  fileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024,
  },
});

/**
 * Middleware setelah multer: unggah file ke Supabase Storage lalu timpa req.file.path dengan URL publiknya
 * (https://<project>.supabase.co/storage/v1/object/public/<bucket>/event/172xxx.jpg).
 * Controller yang membaca req.file.path tidak perlu diubah. Bila gagal, request dihentikan dengan 500
 * (tidak diam-diam menyimpan ke disk). `uploadToCloudinary` dipertahankan sebagai alias agar route tidak berubah.
 */
const uploadToStorage = async (req, res, next) => {
  if (!req.file) return next();

  try {
    const folder = getFolderName(req);
    if (usesLocalDisk()) {
      const dir = path.join(UPLOAD_ROOT, folder);
      fs.mkdirSync(dir, { recursive: true });
      const abs = path.join(dir, `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(req.file.originalname)}`);
      fs.writeFileSync(abs, req.file.buffer);
      req.file.path = toPublicPath(abs); // contoh: /uploads/artis/172xxx-123.jpg
    } else {
      req.file.path = await uploadBuffer(folder, req.file);
    }
    req.file.buffer = undefined; // lepaskan memori
    return next();
  } catch (error) {
    console.error('Upload file gagal:', error.message);
    return res.status(500).json({ success: false, message: 'Gagal menyimpan file ke penyimpanan. Coba lagi beberapa saat.' });
  }
};

// Error handler untuk multer (tidak berubah)
const handleUploadError = (err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({
        success: false,
        message: 'Ukuran file terlalu besar. Maksimal 5MB.',
      });
    }
    return res.status(400).json({
      success: false,
      message: err.message,
    });
  }
  if (err) {
    return res.status(400).json({
      success: false,
      message: err.message,
    });
  }
  next();
};

module.exports = { upload, avatarUpload, uploadToStorage, uploadToCloudinary: uploadToStorage, handleUploadError };