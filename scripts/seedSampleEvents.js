/**
 * Seed 100 event CONTOH lintas kategori (Konser 30, Festival 25, Musik Live 25, Akustik 20),
 * lengkap dengan artis, lokasi, kategori tiket + harga + kuota, dan poster.
 *
 * PENTING: ini data CONTOH untuk pengembangan/demo, bukan jadwal konser sungguhan.
 *  - Artis, judul, dan tanggal fiktif; setiap deskripsi/bio diakhiri "(data contoh)".
 *  - Lokasi memakai venue sungguhan, tetapi tidak ada acara nyata di sana pada tanggal tsb.
 *  - Poster dibuat otomatis (SVG) ke uploads/event/, bukan poster resmi siapa pun.
 *  - Harga/kuota hanya perkiraan wajar menurut skala venue.
 *
 * Aman dijalankan berulang kali (idempotent) dan hasilnya selalu sama (PRNG ber-seed):
 *  - Event dicocokkan lewat nama + tanggal + lokasi; yang sudah ada dilewati, tidak diubah.
 *  - Artis contoh dicari lewat nama + bio, jadi TIDAK akan memakai artis asli yang sudah ada.
 *  - Tidak menghapus apa pun, tidak memanggil sequelize.sync(), satu transaksi.
 *  - File poster ditulis SETELAH transaksi berhasil di-commit.
 *  - Default DRY RUN. Tambahkan --apply untuk menulis. Opsi: --limit=N.
 *
 * Pemakaian (dari folder BE):
 *   node scripts/seedSampleEvents.js            # dry run
 *   node scripts/seedSampleEvents.js --apply    # tulis ke database + buat poster
 */
const fs = require('fs');
const path = require('path');
const { guessKota } = require('../utils/kotaEvent');
const { UPLOAD_ROOT } = require('../utils/uploadPaths');

const MARKER = '(data contoh)';
const SEED = 20261129;
const COMPOSITION = [['Konser', 30], ['Festival', 25], ['Musik Live', 25], ['Akustik', 20]];
const START = Date.UTC(2026, 11, 6); // 6 Des 2026
const END = Date.UTC(2027, 11, 12); // 12 Des 2027
const DAY = 86400000;

/* ------------------------------ PRNG ------------------------------ */

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------ venue ------------------------------ */
// tipe: stadium | arena | hall | outdoor | theater | club. kap = perkiraan kapasitas penonton.
const V = (lokasi, tipe, kap) => ({ lokasi, tipe, kap });
const LAYOUT = { stadium: 'stadium', arena: 'arena', hall: 'arena', theater: 'theater', club: 'club', outdoor: null };

const VENUES = {
  stadium: [
    V('Stadion Madya Gelora Bung Karno, Jakarta', 'stadium', 20000),
    V('Stadion Gelora Bung Tomo, Surabaya', 'stadium', 30000),
    V('Stadion Manahan, Surakarta', 'stadium', 20000),
    V('Jakabaring Sport City, Palembang', 'stadium', 20000),
  ],
  big: [
    V('Indonesia Arena, Jakarta', 'arena', 16000),
    V('Istora Senayan, Jakarta', 'arena', 7000),
    V('Tennis Indoor Senayan, Jakarta', 'arena', 5000),
    V('Jakarta Convention Center, Jakarta', 'hall', 5000),
    V('ICE BSD City, Tangerang', 'hall', 10000),
    V('Sentul International Convention Center (SICC), Bogor', 'hall', 8000),
    V('Sasana Budaya Ganesha, Bandung', 'hall', 4500),
    V('Grand City Convention Hall, Surabaya', 'hall', 4000),
    V('Jogja Expo Center, Yogyakarta', 'hall', 5000),
    V('Celebes Convention Center, Makassar', 'hall', 3500),
    V('Medan International Convention Center, Medan', 'hall', 4000),
    V('Dome Balikpapan, Balikpapan', 'hall', 5000),
  ],
  festival: [
    V('Ecovention Ancol, Jakarta', 'outdoor', 8000),
    V('JIExpo Kemayoran, Jakarta', 'hall', 20000),
    V('Pelataran Candi Prambanan, Yogyakarta', 'outdoor', 15000),
    V('GWK Cultural Park, Badung, Bali', 'outdoor', 10000),
    V('Lapangan Simpang Lima, Semarang', 'outdoor', 15000),
    V('Benteng Vastenburg, Surakarta', 'outdoor', 8000),
    V('Lapangan Gasibu, Bandung', 'outdoor', 20000),
    V('Lapangan Karebosi, Makassar', 'outdoor', 20000),
    V('Benteng Kuto Besak, Palembang', 'outdoor', 8000),
    V('Kebun Raya Bogor, Bogor', 'outdoor', 4000),
    V('Lapangan Merdeka, Medan', 'outdoor', 15000),
    V('ICE BSD City, Tangerang', 'hall', 10000),
  ],
  live: [
    V('Gedung Kesenian Jakarta, Jakarta', 'theater', 450),
    V('Balai Sarbini, Jakarta', 'theater', 1500),
    V('Taman Ismail Marzuki, Jakarta', 'theater', 800),
    V('Gedung Merdeka, Bandung', 'theater', 800),
    V('Taman Budaya Yogyakarta, Yogyakarta', 'theater', 900),
    V('Balai Pemuda, Surabaya', 'theater', 700),
    V('Gedung Kesenian Gajayana, Malang', 'theater', 600),
    V('Taman Budaya Sumatera Utara, Medan', 'theater', 500),
    V('Werdhi Budaya Art Centre, Denpasar, Bali', 'theater', 800),
    V('Balairung Universitas Indonesia, Depok', 'theater', 1000),
    V('Potato Head Beach Club, Seminyak, Bali', 'club', 1500),
    V('Dago Tea House, Bandung', 'club', 300),
    V('Engku Putri Convention Hall, Batam', 'hall', 2000),
    V('Pontianak Convention Center, Pontianak', 'hall', 2000),
  ],
  akustik: [
    V('Saung Angklung Udjo, Bandung', 'theater', 400),
    V('Dago Tea House, Bandung', 'club', 300),
    V('Kota Lama, Semarang', 'outdoor', 1000),
    V('Lembah UGM, Yogyakarta', 'outdoor', 2000),
    V('Malang Creative Center, Malang', 'hall', 1000),
    V('Taman Sriwedari, Surakarta', 'outdoor', 1500),
    V('Pantai Losari, Makassar', 'outdoor', 2000),
    V('Pantai Seminyak, Bali', 'outdoor', 800),
    V('Kebun Raya Bogor, Bogor', 'outdoor', 1500),
    V('Taman Ismail Marzuki, Jakarta', 'theater', 800),
    V('Gedung Kesenian Jakarta, Jakarta', 'theater', 450),
  ],
};

/* ------------------------------ nama ------------------------------ */

const BAND_A = ['Langit', 'Samudra', 'Rimba', 'Senja', 'Fajar', 'Bintang', 'Cahaya', 'Embun', 'Gema', 'Nada', 'Pelita', 'Aksara', 'Cakra', 'Bayu', 'Tirta', 'Nirwana', 'Kencana', 'Mega', 'Ombak', 'Pelangi', 'Rinai', 'Sinar', 'Ufuk', 'Warna', 'Zamrud', 'Lentera', 'Kabut', 'Merapi'];
const BAND_B = ['Collective', 'Project', 'Ensemble', 'Trio', 'Quartet', 'Society', 'Orchestra', 'Syndicate', 'Riders', 'Bersaudara', 'Sound System', 'Crew'];
const SOLO_F = ['Aruna', 'Bima', 'Cinta', 'Dimas', 'Elok', 'Farhan', 'Gendis', 'Hanif', 'Indah', 'Jati', 'Kirana', 'Laras', 'Mahesa', 'Nadira', 'Oka', 'Putri', 'Raka', 'Sekar', 'Tara', 'Utari', 'Vino', 'Wulan', 'Yoga', 'Zahra'];
const SOLO_L = ['Wibisana', 'Kusuma', 'Lestari', 'Santoso', 'Hartono', 'Nugraha', 'Permana', 'Saputra', 'Anggara', 'Maheswari', 'Prameswari', 'Cahyadi', 'Suryadi', 'Kartika', 'Hadiningrat', 'Pangestu'];
const TOURS = ['Lintas Waktu', 'Satu Panggung', 'Cerita Kita', 'Jejak Nada', 'Pulang', 'Nyala', 'Semesta', 'Langkah Baru', 'Gema Kota', 'Bintang Malam', 'Seribu Lampu', 'Garis Cakrawala', 'Detak', 'Rumah Kedua', 'Lagu Untukmu', 'Putar Balik', 'Terang', 'Sebelum Fajar', 'Ruang Tunggu', 'Musim Baru', 'Dari Hati', 'Pesta Malam', 'Kembali Bersama', 'Ombak Rindu', 'Titik Temu', 'Nada Pertama', 'Merdeka Bernyanyi', 'Hari Ini Kita', 'Sinar Timur', 'Tanah Air Beat'];
const FEST_NAMES = ['Nusa Sonic Festival', 'Rimba Beat Fest', 'Sunset Harmony Festival', 'Pesta Nada Nusantara', 'Cakrawala Music Fest', 'Gema Kota Festival', 'Kopi & Konser Fest', 'Laut Biru Music Festival', 'Pelangi Sound Fest', 'Aksara Jazz & Soul Festival', 'Bumi Pasundan Fest', 'Pantai Senja Festival', 'Langit Terbuka Festival', 'Riuh Raya Fest', 'Semesta Nada Festival', 'Jalur Rempah Music Fest', 'Bukit Bintang Festival', 'Lampion Night Fest', 'Nadir Electronic Festival', 'Warna Warni Fest', 'Tepi Sungai Music Fest', 'Gaung Timur Festival', 'Hutan Kota Fest', 'Cahaya Dermaga Festival', 'Satu Bumi Music Fest'];
const GENRES = {
  Konser: ['Pop', 'Pop Rock', 'Rock', 'R&B', 'Hip Hop', 'Indie Pop', 'Electropop'],
  Festival: ['Indie', 'Electronic', 'Reggae', 'Pop', 'Jazz Fusion', 'Hip Hop', 'Rock'],
  'Musik Live': ['Jazz', 'Blues', 'Funk', 'Soul', 'Indie Rock', 'Reggae', 'Ska', 'Pop Punk', 'Folk Rock'],
  Akustik: ['Folk', 'Akustik Pop', 'Singer-Songwriter', 'Bossa Nova', 'Keroncong Modern'],
};
const ASAL = ['Jakarta', 'Bandung', 'Yogyakarta', 'Surabaya', 'Malang', 'Medan', 'Makassar', 'Denpasar', 'Semarang', 'Solo'];

/* ------------------------- tier tiket per kategori ------------------------- */
// f = pengali harga dasar, share = porsi kapasitas. Nama sengaja memuat kata kunci yang dipetakan FE
// ke zona denah (lounge/pit/balkon/sayap/festival), satu zona per kategori.
const TIERS = {
  konserA: [
    { n: 'Balkon Atas', f: 0.7, s: 0.22 }, { n: 'Tribun Samping', f: 1.0, s: 0.26 },
    { n: 'Festival Standing', f: 1.45, s: 0.28 }, { n: 'Platinum Lounge', f: 2.2, s: 0.1 }, { n: 'VIP Front Pit', f: 3.0, s: 0.08 },
  ],
  konserB: [
    { n: 'CAT 2', f: 0.7, s: 0.22 }, { n: 'CAT 1', f: 1.0, s: 0.26 },
    { n: 'Festival', f: 1.45, s: 0.28 }, { n: 'Platinum', f: 2.2, s: 0.1 }, { n: 'VIP', f: 3.0, s: 0.08 },
  ],
  festival: [
    { n: 'Early Bird - Festival Pass', f: 0.7, s: 0.15 }, { n: 'Presale - Festival Pass', f: 0.9, s: 0.25 },
    { n: 'Regular - Festival Pass', f: 1.15, s: 0.4 }, { n: 'VIP Lounge Pass', f: 2.6, s: 0.08 },
  ],
  club: [
    { n: 'Presale Standing', f: 0.75, s: 0.2 }, { n: 'Reguler Standing', f: 1.0, s: 0.5 },
    { n: 'VIP Front Pit', f: 1.9, s: 0.1 }, { n: 'Meja Untuk 4 Orang', f: 3.4, s: 0.06 },
  ],
  theater: [
    { n: 'Balkon', f: 0.75, s: 0.25 }, { n: 'Reguler Seating', f: 1.0, s: 0.5 }, { n: 'Premium Front Row', f: 1.9, s: 0.15 },
  ],
  akustik: [
    { n: 'Presale Reguler', f: 0.8, s: 0.25 }, { n: 'Tiket Reguler', f: 1.0, s: 0.45 }, { n: 'Duo Ticket (2 Orang)', f: 1.8, s: 0.15 },
    { n: 'VIP Front Row', f: 2.3, s: 0.08 }, { n: 'Paket Meet & Greet', f: 3.2, s: 0.07 },
  ],
};

/* ------------------------------ util ------------------------------ */

const pad = (n) => String(n).padStart(2, '0');
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
const norm = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const sameDay = (a, b) => new Date(a).toISOString().slice(0, 10) === new Date(b).toISOString().slice(0, 10);
const roundTo = (n, step) => Math.max(step, Math.round(n / step) * step);
const stepFor = (n) => (n < 100000 ? 5000 : n < 1000000 ? 25000 : 50000);
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MEI', 'JUN', 'JUL', 'AGU', 'SEP', 'OKT', 'NOV', 'DES'];

/** Susun kategori tiket: harga naik tegas, dibulatkan, kuota mengikuti kapasitas venue. */
function makeTickets(tiers, baseNominal, kapasitas) {
  const totalShare = tiers.reduce((a, t) => a + t.s, 0);
  let prev = 0;
  return tiers.map((t) => {
    let harga = roundTo(baseNominal * t.f, stepFor(baseNominal * t.f));
    if (harga <= prev) harga = prev + stepFor(prev);
    prev = harga;
    const kuota = Math.max(10, Math.round((kapasitas * 0.9 * t.s) / totalShare / 10) * 10);
    return { nama_kelas: t.n, harga, kuota };
  });
}

/* ------------------------------ generator ------------------------------ */

function buildEvents() {
  const rand = mulberry32(SEED);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const between = (a, b) => a + rand() * (b - a);
  const shuffle = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };

  const nameSet = new Set();
  const names = shuffle([
    ...BAND_A.flatMap((a) => BAND_B.map((b) => `${a} ${b}`)),
    ...SOLO_F.flatMap((f) => SOLO_L.map((l) => `${f} ${l}`)),
  ]);
  const bands = names.filter((n) => BAND_B.some((b) => n.endsWith(` ${b}`)));
  const solos = names.filter((n) => !bands.includes(n));
  const nextName = (preferBand) => {
    const pool = preferBand ? bands : solos;
    let n;
    do { n = pool.shift(); } while (n && nameSet.has(n));
    nameSet.add(n);
    return n;
  };

  const tours = shuffle(TOURS);
  const fests = shuffle(FEST_NAMES);
  const usedSlot = new Set();
  const usedTitle = new Set();

  const pickDate = (venue, weekdays, times) => {
    for (let i = 0; i < 500; i++) {
      const ms = START + Math.floor(rand() * ((END - START) / DAY)) * DAY;
      const d = new Date(ms);
      if (!weekdays.includes(d.getUTCDay())) continue;
      const key = `${venue.lokasi}|${ms}`;
      if (usedSlot.has(key)) continue;
      usedSlot.add(key);
      const [hh, mm] = pick(times);
      return { ms, d, iso: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(hh)}:${pad(mm)}:00+07:00`, jam: `${pad(hh)}.${pad(mm)}` };
    }
    throw new Error('Gagal memilih tanggal unik');
  };

  const out = [];
  const asalDari = () => pick(ASAL);

  for (const [kategori, jumlah] of COMPOSITION) {
    for (let i = 0; i < jumlah; i++) {
      const genre = pick(GENRES[kategori]);
      const artisNama = nextName(kategori === 'Konser' || kategori === 'Festival');
      let venue; let tiers; let base; let judul; let deskripsi; let when; let days = 1;

      if (kategori === 'Konser') {
        venue = rand() < 0.2 ? pick(VENUES.stadium) : pick(VENUES.big);
        when = pickDate(venue, [5, 6, 0], [[19, 0], [19, 30], [20, 0]]);
        const nominal = venue.tipe === 'stadium' ? between(750000, 1300000) : venue.kap >= 7000 ? between(450000, 850000) : between(300000, 600000);
        base = nominal;
        tiers = rand() < 0.5 ? TIERS.konserA : TIERS.konserB;
        if (rand() < 0.6) tiers = tiers.filter((t) => !/Platinum/.test(t.n)); // 4 kategori
        const kota = guessKota(venue.lokasi, { segmenAkhir: true });
        const tpl = i % 3;
        const tour = tours.shift();
        judul = tpl === 0 ? `${artisNama} Live in ${kota}` : tpl === 1 ? `${artisNama}: ${tour} Tour ${kota}` : `${tour} Live in Concert - ${artisNama}`;
        deskripsi = `Konser tunggal ${artisNama} (${genre}) di ${venue.lokasi}. ${MARKER}`;
      } else if (kategori === 'Festival') {
        venue = pick(VENUES.festival);
        days = rand() < 0.45 ? 2 : 1;
        when = pickDate(venue, days === 2 ? [6] : [6, 0], [[13, 0], [14, 0], [15, 0], [16, 0]]);
        base = between(250000, 550000) * (days === 2 ? 1.7 : 1);
        tiers = TIERS.festival.map((t) => ({ ...t, n: days === 2 ? t.n.replace('Pass', '2-Day Pass') : t.n }));
        judul = `${fests.shift()} ${when.d.getUTCFullYear()}`;
        deskripsi = `Festival musik ${days} hari di ${venue.lokasi} dengan ${artisNama} (${genre}) sebagai headliner. ${MARKER}`;
      } else if (kategori === 'Musik Live') {
        venue = pick(VENUES.live);
        when = pickDate(venue, [4, 5, 6], [[19, 30], [20, 0], [20, 30]]);
        base = between(90000, 250000);
        tiers = venue.tipe === 'club' ? TIERS.club : venue.tipe === 'theater' ? TIERS.theater : TIERS.club;
        const kota = guessKota(venue.lokasi, { segmenAkhir: true });
        const tpl = i % 3;
        judul = tpl === 0 ? `${genre} Night with ${artisNama}` : tpl === 1 ? `${artisNama} Live Session - ${kota}` : `Panggung ${genre}: ${artisNama}`;
        deskripsi = `Pertunjukan musik ${genre.toLowerCase()} bersama ${artisNama} di ${venue.lokasi}. ${MARKER}`;
      } else {
        venue = pick(VENUES.akustik);
        when = pickDate(venue, [5, 6, 0], [[16, 0], [18, 30], [19, 0]]);
        base = between(60000, 180000);
        tiers = shuffle(TIERS.akustik).slice(0, 3 + Math.floor(rand() * 3));
        tiers = TIERS.akustik.filter((t) => tiers.includes(t) || t.n === 'Tiket Reguler');
        const tpl = i % 5;
        judul = ['Akustik Senja', 'Sunset Acoustic Session', 'Ngopi & Nada bersama', 'Intimate Acoustic', 'Panggung Kecil'][tpl];
        judul = tpl === 1 ? `${judul} - ${artisNama}` : tpl === 2 ? `${judul} ${artisNama}` : `${judul}: ${artisNama}`;
        deskripsi = `Sesi akustik intim ${artisNama} (${genre}) di ${venue.lokasi}. ${MARKER}`;
      }

      if (usedTitle.has(judul)) judul = `${judul} (${guessKota(venue.lokasi, { segmenAkhir: true })})`;
      usedTitle.add(judul);

      const kota = guessKota(venue.lokasi, { segmenAkhir: true });
      out.push({
        kategori,
        poster: { jam: when.jam, ms: when.ms },
        artis: { nama: artisNama, genre, bio: `Musisi ${genre.toLowerCase()} asal ${asalDari()}. ${MARKER}` },
        event: {
          nama_event: judul,
          deskripsi,
          tanggal: when.iso,
          lokasi: venue.lokasi,
          kota,
          venue_layout: LAYOUT[venue.tipe],
          kategori_event: kategori,
          status: 'aktif',
        },
        kategoriTiket: makeTickets(tiers, base, venue.kap),
      });
    }
  }

  out.sort((a, b) => a.poster.ms - b.poster.ms);
  out.forEach((o, i) => { o.event.image_url = `/uploads/event/contoh-${pad(i + 1).padStart(3, '0')}-${slug(o.event.nama_event)}.svg`; });
  return out;
}

/* ------------------------------ poster SVG ------------------------------ */

const PALETTES = [
  { bg: ['#0F3D38', '#0B2F2B'], accent: '#F59E0B', ink: '#FFF4DC', shape: '#14524A' },
  { bg: ['#1F2937', '#111827'], accent: '#F59E0B', ink: '#FFFBF5', shape: '#374151' },
  { bg: ['#7C2D12', '#431407'], accent: '#FDBA74', ink: '#FFF7ED', shape: '#9A3412' },
  { bg: ['#4C1D95', '#2E1065'], accent: '#FCD34D', ink: '#F5F3FF', shape: '#5B21B6' },
  { bg: ['#0F766E', '#134E4A'], accent: '#FDE68A', ink: '#F0FDFA', shape: '#115E59' },
  { bg: ['#9F1239', '#4C0519'], accent: '#FECDD3', ink: '#FFF1F2', shape: '#BE123C' },
  { bg: ['#1E3A8A', '#172554'], accent: '#FBBF24', ink: '#EFF6FF', shape: '#1D4ED8' },
  { bg: ['#365314', '#1A2E05'], accent: '#FDE047', ink: '#F7FEE7', shape: '#3F6212' },
];
const PALETTE_BY = {
  Konser: [0, 1, 3, 6], Festival: [2, 4, 7, 5], 'Musik Live': [1, 5, 6, 3], Akustik: [2, 7, 4, 0],
  'Stand-up Comedy': [1, 2, 5, 3], 'Fan Meeting': [5, 3, 6, 4], Teater: [5, 3, 2, 1], Olahraga: [7, 6, 0, 4],
  Workshop: [4, 0, 2, 7], Seminar: [6, 1, 0, 4], Pameran: [1, 3, 4, 2], Kuliner: [2, 7, 5, 0],
};

function wrap(text, max) {
  const lines = []; let cur = '';
  for (const w of text.split(/\s+/)) {
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= max) cur += ' ' + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

// Font judul poster: Big Shoulders Display (sama dengan website) ditanam langsung di SVG supaya tampil
// sama di semua perangkat. Opsional: `npm i -D @fontsource/big-shoulders-display`. Tanpa paket itu,
// poster memakai font sistem (Impact/Arial Narrow) dengan ukuran huruf yang lebih konservatif.
let fontCss;
function embeddedFontCss() {
  if (fontCss !== undefined) return fontCss;
  const file = path.join(__dirname, '..', 'node_modules', '@fontsource', 'big-shoulders-display', 'files', 'big-shoulders-display-latin-800-normal.woff2');
  fontCss = fs.existsSync(file)
    ? `@font-face{font-family:'BSD';font-weight:800;font-style:normal;src:url(data:font/woff2;base64,${fs.readFileSync(file).toString('base64')}) format('woff2')}`
    : '';
  return fontCss;
}

/** Poster 800x1000 (rasio 4:5 seperti kartu di FE). Murni string SVG, tanpa dependensi wajib. */
function renderPoster(item, index) {
  const r = mulberry32(SEED + index * 7919);
  const pal = PALETTES[PALETTE_BY[item.kategori][Math.floor(r() * 4)]];
  const e = item.event;
  const d = new Date(item.poster.ms);
  const tanggal = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  const [venue, ...rest] = e.lokasi.split(',');
  const kota = (rest.length ? rest[rest.length - 1] : '').trim();
  const css = embeddedFontCss();
  const FONT = css ? "'BSD',Impact,'Arial Narrow',sans-serif" : "Impact,'Arial Narrow',Arial,sans-serif";
  const CW = css ? 0.47 : 0.72; // lebar rata-rata huruf kapital (em), dibulatkan ke atas agar tidak meluber

  // motif latar menurut kategori
  let motif = '';
  const circle = (cx, cy, rad, o) => `<circle cx="${cx}" cy="${cy}" r="${rad}" fill="${pal.shape}" opacity="${o}"/>`;
  motif += circle(Math.round(150 + r() * 500), Math.round(120 + r() * 200), Math.round(190 + r() * 120), 0.55);
  motif += circle(Math.round(100 + r() * 600), Math.round(260 + r() * 160), Math.round(90 + r() * 90), 0.4);
  if (item.kategori === 'Konser') {
    for (let k = 0; k < 9; k++) motif += `<rect x="${-100 + k * 110}" y="0" width="26" height="520" fill="${pal.accent}" opacity="0.10" transform="skewX(-18)"/>`;
  } else if (item.kategori === 'Festival') {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 11; x++) motif += `<circle cx="${40 + x * 72}" cy="${150 + y * 52}" r="4" fill="${pal.accent}" opacity="0.22"/>`;
  } else if (item.kategori === 'Musik Live') {
    for (let k = 0; k < 14; k++) motif += `<rect x="0" y="${90 + k * 32}" width="800" height="3" fill="${pal.accent}" opacity="${(0.06 + (k % 3) * 0.05).toFixed(2)}"/>`;
  } else if (item.kategori === 'Akustik') {
    // matahari terbenam di atas area judul (tidak menimpa teks)
    motif += `<circle cx="400" cy="250" r="125" fill="${pal.accent}" opacity="0.9"/>`;
    for (let k = 0; k < 4; k++) motif += `<rect x="250" y="${268 + k * 22}" width="300" height="${6 + k * 3}" fill="${pal.bg[1]}"/>`;
  } else if (item.kategori === 'Stand-up Comedy') {
    // kerucut sorot lampu dari atas
    motif += `<polygon points="400,0 170,520 630,520" fill="${pal.accent}" opacity="0.16"/><polygon points="400,0 280,520 520,520" fill="${pal.accent}" opacity="0.14"/>`;
  } else if (item.kategori === 'Fan Meeting') {
    // kilau bintang kecil
    for (let k = 0; k < 26; k++) {
      const x = Math.round(40 + r() * 720); const y = Math.round(130 + r() * 400); const z = Math.round(6 + r() * 12);
      motif += `<path d="M${x} ${y - z}L${x + z / 3} ${y - z / 3}L${x + z} ${y}L${x + z / 3} ${y + z / 3}L${x} ${y + z}L${x - z / 3} ${y + z / 3}L${x - z} ${y}L${x - z / 3} ${y - z / 3}Z" fill="${pal.accent}" opacity="0.3"/>`;
    }
  } else if (item.kategori === 'Teater') {
    // tirai panggung
    for (let k = 0; k < 8; k++) motif += `<rect x="${k * 100}" y="0" width="52" height="520" fill="${pal.accent}" opacity="${k % 2 ? 0.07 : 0.13}"/>`;
  } else if (item.kategori === 'Olahraga') {
    // garis lapangan: lingkaran tengah + garis tengah
    motif += `<circle cx="400" cy="300" r="150" fill="none" stroke="${pal.accent}" stroke-width="5" opacity="0.3"/><rect x="0" y="297" width="800" height="6" fill="${pal.accent}" opacity="0.3"/>`;
  } else if (item.kategori === 'Workshop') {
    // kisi titik seperti kertas gambar
    for (let y = 0; y < 8; y++) for (let x = 0; x < 11; x++) motif += `<rect x="${36 + x * 72}" y="${146 + y * 52}" width="9" height="9" fill="${pal.accent}" opacity="0.22"/>`;
  } else if (item.kategori === 'Seminar') {
    // deretan panel presentasi
    for (let k = 0; k < 5; k++) motif += `<rect x="${60 + k * 140}" y="${420 - k * 60}" width="100" height="${100 + k * 60}" fill="${pal.accent}" opacity="0.12"/>`;
  } else if (item.kategori === 'Pameran') {
    // bingkai bersarang
    for (let k = 0; k < 4; k++) motif += `<rect x="${130 + k * 40}" y="${130 + k * 40}" width="${540 - k * 80}" height="${360 - k * 70}" fill="none" stroke="${pal.accent}" stroke-width="3" opacity="${(0.34 - k * 0.07).toFixed(2)}"/>`;
  } else {
    // Kuliner: cincin piring
    for (let k = 0; k < 4; k++) motif += `<circle cx="400" cy="290" r="${70 + k * 45}" fill="none" stroke="${pal.accent}" stroke-width="${k === 0 ? 10 : 3}" opacity="${(0.34 - k * 0.06).toFixed(2)}"/>`;
  }

  // judul: ukuran terbesar yang muat (maks 4 baris), lebar dihitung dari lebar huruf rata-rata
  const judul = e.nama_event.toUpperCase();
  let fs = 112; let lines = [judul];
  for (const size of [112, 100, 88, 76, 66, 58]) {
    const maxChars = Math.floor(688 / (CW * size));
    const cand = wrap(judul, maxChars);
    fs = size; lines = cand;
    if (cand.length <= 4 && cand.every((l) => l.length <= maxChars)) break;
  }
  const lh = Math.round(fs * 1.02);
  const y0 = 735 - (lines.length - 1) * lh;
  const titleSvg = lines.map((ln, k) => `<text x="56" y="${y0 + k * lh}" font-family="${FONT}" font-size="${fs}" font-weight="800" fill="${pal.ink}">${xml(ln)}</text>`).join('');

  const cut = (txt, n) => (txt.length > n ? `${txt.slice(0, n - 1).trim()}…` : txt);
  const artis = cut(item.artis.nama.toUpperCase(), 26);
  const pillW = item.kategori.length * 15 + 44;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1000" width="800" height="1000" role="img" aria-label="${xml(e.nama_event)}">
<defs>${css ? `<style>${css}</style>` : ''}<linearGradient id="g" x1="0" y1="0" x2="0.6" y2="1"><stop offset="0" stop-color="${pal.bg[0]}"/><stop offset="1" stop-color="${pal.bg[1]}"/></linearGradient></defs>
<rect width="800" height="1000" fill="url(#g)"/>${motif}
<rect x="56" y="56" width="${pillW}" height="42" rx="21" fill="${pal.accent}"/>
<text x="${56 + pillW / 2}" y="84" text-anchor="middle" font-family="Arial,sans-serif" font-size="17" font-weight="700" letter-spacing="3" fill="#1F2937">${xml(item.kategori.toUpperCase())}</text>
<text x="744" y="86" text-anchor="end" font-family="${FONT}" font-size="30" font-weight="800" letter-spacing="2" fill="${pal.ink}" opacity="0.85">DR STAR</text>
${titleSvg}
<text x="56" y="787" font-family="Arial,sans-serif" font-size="24" font-weight="700" letter-spacing="3" fill="${pal.accent}">${xml(artis)}</text>
<line x1="56" y1="852" x2="744" y2="852" stroke="${pal.ink}" stroke-opacity="0.35" stroke-width="2" stroke-dasharray="9 9"/>
<circle cx="0" cy="852" r="22" fill="${pal.bg[1]}"/><circle cx="800" cy="852" r="22" fill="${pal.bg[1]}"/>
<text x="56" y="924" font-family="${FONT}" font-size="60" font-weight="800" fill="${pal.accent}">${xml(tanggal)}</text>
<text x="56" y="960" font-family="Arial,sans-serif" font-size="21" fill="${pal.ink}" opacity="0.85">${xml(item.poster.jam)} WIB</text>
<text x="744" y="904" text-anchor="end" font-family="Arial,sans-serif" font-size="20" font-weight="700" fill="${pal.ink}">${xml(cut(venue.trim(), 26))}</text>
<text x="744" y="934" text-anchor="end" font-family="Arial,sans-serif" font-size="20" fill="${pal.ink}" opacity="0.85">${xml(kota)}</text>
<text x="744" y="976" text-anchor="end" font-family="Arial,sans-serif" font-size="14" letter-spacing="2" fill="${pal.ink}" opacity="0.4">POSTER CONTOH</text>
</svg>
`;
}

/* ------------------------------ seeder ------------------------------ */

// `events` (opsional): daftar item siap seed menggantikan buildEvents(); dipakai scripts/seedKategoriBaru.js.
async function seedSampleEvents(models, { apply = false, limit, log = console.log, posterDir = path.join(UPLOAD_ROOT, 'event'), events } = {}) {
  const { sequelize, Artis, Event, KategoriTiket } = models;
  const all = events || buildEvents();
  const data = limit ? all.slice(0, limit) : all;
  const stats = { event: 0, artis: 0, kategori: 0, dilewati: 0, poster: 0 };
  const posters = [];
  const verb = apply ? 'Buat' : 'Akan dibuat';

  const t = await sequelize.transaction();
  try {
    for (const item of data) {
      const e = item.event;
      const index = all.indexOf(item);
      const sama = await Event.findAll({ where: { nama_event: e.nama_event }, transaction: t });
      if (sama.some((row) => sameDay(row.tanggal, e.tanggal) && norm(row.lokasi) === norm(e.lokasi))) {
        stats.dilewati += 1;
        log(`= Lewati (sudah ada, tidak diubah): ${e.nama_event}`);
        continue;
      }

      let artis = await Artis.findOne({ where: { nama: item.artis.nama, bio: item.artis.bio }, transaction: t });
      if (!artis) {
        stats.artis += 1;
        if (apply) artis = await Artis.create({ nama: item.artis.nama, bio: item.artis.bio, genre: item.artis.pakaiGenre ? item.artis.genre : undefined }, { transaction: t });
      }

      stats.event += 1;
      stats.kategori += item.kategoriTiket.length;
      const harga = item.kategoriTiket.map((k) => k.harga);
      log(`+ ${verb} [${item.kategori}] ${e.nama_event} | ${e.tanggal.slice(0, 10)} | ${e.lokasi} | ${item.kategoriTiket.length} kategori Rp${Math.min(...harga).toLocaleString('id-ID')}-${Math.max(...harga).toLocaleString('id-ID')}`);

      if (apply) {
        const event = await Event.create({ ...e, artist_id: artis.id }, { transaction: t });
        await KategoriTiket.bulkCreate(
          item.kategoriTiket.map((k) => ({ ...k, event_id: event.id, terjual: 0 })),
          { transaction: t, validate: true }
        );
        posters.push({ file: path.join(posterDir, path.basename(e.image_url)), svg: renderPoster(item, index) });
      }
    }

    if (apply) await t.commit();
    else await t.rollback();
  } catch (error) {
    await t.rollback();
    throw error;
  }

  if (apply && posters.length) {
    fs.mkdirSync(posterDir, { recursive: true });
    for (const p of posters) { fs.writeFileSync(p.file, p.svg, 'utf8'); stats.poster += 1; }
  }
  return stats;
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const limitArg = args.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : undefined;

  if (process.env.NODE_ENV === 'production' && !args.includes('--allow-production')) {
    console.error('NODE_ENV=production: seed dibatalkan. Tambahkan --allow-production jika memang disengaja.');
    process.exit(1);
  }

  const models = require('../models');
  try {
    await models.sequelize.authenticate();
    console.log(apply ? 'MODE APPLY: data akan ditulis.\n' : 'MODE DRY RUN: tidak ada yang ditulis (pakai --apply untuk menulis).\n');
    const s = await seedSampleEvents(models, { apply, limit });
    console.log(`\nRingkasan: event baru ${s.event}, artis baru ${s.artis}, kategori tiket baru ${s.kategori}, dilewati ${s.dilewati}, poster dibuat ${s.poster}.` + (apply ? '' : ' (dry run, belum ditulis)'));
  } catch (error) {
    console.error('Seed gagal, tidak ada perubahan database yang disimpan:', error.message);
    process.exitCode = 1;
  } finally {
    await models.sequelize.close();
  }
}

if (require.main === module) main();

module.exports = { buildEvents, renderPoster, seedSampleEvents, makeTickets, MARKER };