// Batasi percobaan login. Hanya percobaan GAGAL (status >= 400) yang dihitung, jadi pengguna yang benar tidak
// pernah terhambat oleh login berhasilnya sendiri.
//
//   * per akun (email) : maks LOGIN_MAX_GAGAL_AKUN (default 8) kegagalan / LOGIN_WINDOW_MENIT (default 15) menit.
//                        Ini yang menahan tebakan password pada satu akun (mis. akun admin) dari banyak IP sekaligus.
//   * per IP           : maks LOGIN_MAX_GAGAL_IP (default 30) kegagalan / jendela yang sama (menahan tebakan ke banyak akun).
//
// Konsekuensi yang disengaja: orang lain yang sengaja salah mengetik password sebuah akun 8x bisa mengunci akun itu
// selama satu jendela (default 15 menit) dari login. Counter ada di memori server, jadi reset saat server restart.
const rateLimit = require('express-rate-limit');

const angka = (nilai, bawaan) => {
  const n = Number(nilai);
  return Number.isInteger(n) && n > 0 ? n : bawaan;
};

const WINDOW_MENIT = angka(process.env.LOGIN_WINDOW_MENIT, 15);
const MAKS_AKUN = angka(process.env.LOGIN_MAX_GAGAL_AKUN, 8);
const MAKS_IP = angka(process.env.LOGIN_MAX_GAGAL_IP, 30);

const kunciEmail = (req) => {
  const email = req.body && typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  return `login:${email || 'kosong'}`.slice(0, 200);
};

const tolak = (req, res) => {
  const resetMs = req.rateLimit && req.rateLimit.resetTime ? new Date(req.rateLimit.resetTime).getTime() - Date.now() : WINDOW_MENIT * 60000;
  const menit = Math.max(1, Math.ceil(resetMs / 60000));
  res.status(429).json({
    success: false,
    message: `Terlalu banyak percobaan login yang gagal. Coba lagi dalam ${menit} menit.`,
  });
};

const dasar = {
  windowMs: WINDOW_MENIT * 60 * 1000,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  handler: tolak,
};

const loginAkunLimiter = rateLimit({ ...dasar, limit: MAKS_AKUN, keyGenerator: kunciEmail });
const loginIpLimiter = rateLimit({ ...dasar, limit: MAKS_IP });

module.exports = { loginAkunLimiter, loginIpLimiter, MAKS_AKUN, MAKS_IP, WINDOW_MENIT };
