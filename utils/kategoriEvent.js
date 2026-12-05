// Satu-satunya sumber daftar kategori event di backend.
// slug dipakai di URL FE (/kategori/<slug>), label disimpan di kolom events.kategori_event.
//
// Field tambahan (dipakai FE lewat GET /api/event/kategori, jadi FE tidak perlu menyalin daftar ini):
//   kelompok  : pengelompokan untuk navigasi (musik | pertunjukan | olahraga | belajar | gaya-hidup)
//   ikon      : nama ikon lucide-react yang disarankan
//   tagline   : kalimat pendek untuk judul halaman kategori
//   deskripsi : satu-dua kalimat untuk halaman kategori
//
// MENAMBAH KATEGORI: tambahkan satu baris di sini, lalu buat migration baru yang memperbarui
// CHECK constraint chk_events_kategori_event (lihat migrations/20261205_perluas_kategori_event.sql).
// tests/kategoriEvent.test.js memastikan daftar ini dan migration tetap sama.
const KATEGORI_EVENT = [
  // --- Musik ---
  {
    slug: 'konser', label: 'Konser', kelompok: 'musik', ikon: 'music',
    tagline: 'Satu panggung, satu nama, ribuan suara.',
    deskripsi: 'Tur artis dan show tunggal dengan kelas tiket bertingkat, dari tribun sampai barisan depan.',
  },
  {
    slug: 'festival', label: 'Festival', kelompok: 'musik', ikon: 'party-popper',
    tagline: 'Banyak panggung, satu hari yang panjang.',
    deskripsi: 'Festival musik multi-artis dengan tiket terusan, early bird, dan paket VIP.',
  },
  {
    slug: 'musik-live', label: 'Musik Live', kelompok: 'musik', ikon: 'mic-vocal',
    tagline: 'Dekat dengan panggung, dekat dengan bunyinya.',
    deskripsi: 'Pertunjukan band dan musisi di venue kecil sampai menengah: live house, teater, dan klub.',
  },
  {
    slug: 'akustik', label: 'Akustik', kelompok: 'musik', ikon: 'guitar',
    tagline: 'Pelan, hangat, dan nyaris tanpa jarak.',
    deskripsi: 'Sesi akustik intim di tempat yang tenang, cocok untuk menikmati lirik dari dekat.',
  },

  // --- Pertunjukan ---
  {
    slug: 'stand-up-comedy', label: 'Stand-up Comedy', kelompok: 'pertunjukan', ikon: 'laugh',
    tagline: 'Satu mikrofon, satu jam, perut sakit.',
    deskripsi: 'Show tunggal dan open mic komika dari berbagai kota, lengkap dengan tiket meja dan barisan depan.',
  },
  {
    slug: 'fan-meeting', label: 'Fan Meeting', kelompok: 'pertunjukan', ikon: 'sparkles',
    tagline: 'Bertemu langsung, tanpa layar di antara kita.',
    deskripsi: 'Fan meeting dan meet & greet dengan paket soundcheck, foto bersama, dan tanda tangan.',
  },
  {
    slug: 'teater', label: 'Teater', kelompok: 'pertunjukan', ikon: 'drama',
    tagline: 'Tirai naik, cerita dimulai.',
    deskripsi: 'Teater, drama musikal, tari, dan pertunjukan panggung dengan tempat duduk bernomor.',
  },

  // --- Olahraga ---
  {
    slug: 'olahraga', label: 'Olahraga', kelompok: 'olahraga', ikon: 'trophy',
    tagline: 'Dukung dari tribun, rasakan sampai garis akhir.',
    deskripsi: 'Pertandingan liga, turnamen, dan event lari dengan tiket tribun dan paket peserta.',
  },

  // --- Belajar ---
  {
    slug: 'workshop', label: 'Workshop', kelompok: 'belajar', ikon: 'lightbulb',
    tagline: 'Datang bawa rasa penasaran, pulang bawa karya.',
    deskripsi: 'Kelas praktik singkat dengan kuota terbatas: musik, seni, kriya, fotografi, dan kreatif lainnya.',
  },
  {
    slug: 'seminar', label: 'Seminar', kelompok: 'belajar', ikon: 'presentation',
    tagline: 'Dengar dari yang sudah menjalani.',
    deskripsi: 'Seminar, talkshow, dan konferensi dengan tiket pelajar, umum, dan paket networking.',
  },

  // --- Gaya hidup ---
  {
    slug: 'pameran', label: 'Pameran', kelompok: 'gaya-hidup', ikon: 'frame',
    tagline: 'Jalan pelan-pelan, lihat lebih banyak.',
    deskripsi: 'Pameran seni, pop culture, dan ekspo dengan tiket harian, akhir pekan, dan terusan.',
  },
  {
    slug: 'kuliner', label: 'Kuliner', kelompok: 'gaya-hidup', ikon: 'utensils',
    tagline: 'Datang lapar, pulang puas.',
    deskripsi: 'Festival makanan, wine & coffee tasting, dan pasar jajanan dengan tiket masuk plus voucher.',
  },
];

const LABELS = KATEGORI_EVENT.map((k) => k.label);

const KELOMPOK_EVENT = [
  { key: 'musik', label: 'Musik' },
  { key: 'pertunjukan', label: 'Pertunjukan' },
  { key: 'olahraga', label: 'Olahraga' },
  { key: 'belajar', label: 'Belajar' },
  { key: 'gaya-hidup', label: 'Gaya Hidup' },
];

/** Terima slug ("musik-live") atau label ("Musik Live"); kembalikan label baku atau null. */
function resolveKategoriEvent(value) {
  if (value === undefined || value === null) return null;
  const v = String(value).trim().toLowerCase();
  if (!v) return null;
  const hit = KATEGORI_EVENT.find((k) => k.slug === v || k.label.toLowerCase() === v);
  return hit ? hit.label : null;
}

module.exports = { KATEGORI_EVENT, KELOMPOK_EVENT, LABELS, resolveKategoriEvent };
