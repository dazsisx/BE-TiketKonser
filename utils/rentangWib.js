// Rentang tanggal "YYYY-MM-DD" menurut WIB (Asia/Jakarta, UTC+7 tanpa DST) -> batas Date (UTC).
// Dipakai riwayat, laporan, dan shift supaya "satu hari" selalu dipotong pada 00:00 WIB, bukan UTC.
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const KUNCI = /^\d{4}-\d{2}-\d{2}$/;

const httpError = (status, message) => {
  const err = new Error(message);
  err.status = status;
  return err;
};

/** 00:00:00 WIB pada tanggal `kunci` sebagai Date, atau null jika bukan tanggal kalender yang valid. */
const awalHariWIB = (kunci) => {
  if (typeof kunci !== 'string' || !KUNCI.test(kunci)) return null;
  const date = new Date(`${kunci}T00:00:00+07:00`);
  if (Number.isNaN(date.getTime())) return null;
  // Tolak tanggal yang "meluap" seperti 2026-02-31 (JS bisa menggesernya ke Maret).
  return kunciWIB(date) === kunci ? date : null;
};

/** Tanggal WIB (YYYY-MM-DD) dari sebuah instan waktu. */
const kunciWIB = (date) => new Date(date.getTime() + WIB_OFFSET_MS).toISOString().slice(0, 10);

const tambahHari = (kunci, hari) => kunciWIB(new Date(awalHariWIB(kunci).getTime() + hari * DAY_MS));

/**
 * Parse ?dari=&sampai= (keduanya opsional, inklusif, WIB).
 * Mengembalikan { dari, sampai, mulai, selesai }: `mulai` inklusif, `selesai` eksklusif (awal hari setelah `sampai`),
 * atau null jika batas itu tidak diberikan. Melempar error 400 bila format salah / dari > sampai.
 */
const parseRentang = (dari, sampai) => {
  const d = dari === undefined || dari === '' ? null : String(dari);
  const s = sampai === undefined || sampai === '' ? null : String(sampai);
  const mulai = d ? awalHariWIB(d) : null;
  const akhirHari = s ? awalHariWIB(s) : null;
  if (d && !mulai) throw httpError(400, 'Parameter dari harus berupa tanggal valid berformat YYYY-MM-DD.');
  if (s && !akhirHari) throw httpError(400, 'Parameter sampai harus berupa tanggal valid berformat YYYY-MM-DD.');
  if (mulai && akhirHari && mulai > akhirHari) throw httpError(400, 'Tanggal "dari" tidak boleh setelah "sampai".');
  return {
    dari: d,
    sampai: s,
    mulai,
    selesai: akhirHari ? new Date(akhirHari.getTime() + DAY_MS) : null,
  };
};

/** Escape % _ \ agar teks pencarian pengguna dibaca harfiah oleh LIKE/ILIKE. */
const escapeLike = (text) => String(text).replace(/[\\%_]/g, '\\$&');

module.exports = { WIB_OFFSET_MS, DAY_MS, awalHariWIB, kunciWIB, tambahHari, parseRentang, escapeLike };
