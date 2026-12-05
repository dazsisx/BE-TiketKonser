/**
 * Seed acara CONTOH untuk 8 kategori baru: Stand-up Comedy, Fan Meeting, Teater, Olahraga,
 * Workshop, Seminar, Pameran, Kuliner (5 acara per kategori = 40 acara).
 *
 * Sama seperti scripts/seedSampleEvents.js, ini data CONTOH untuk pengembangan/demo:
 *  - Nama pelaku, judul, dan tanggal fiktif; setiap deskripsi/bio diakhiri "(data contoh)".
 *  - Lokasi memakai venue sungguhan, tetapi tidak ada acara nyata di sana pada tanggal tsb.
 *  - Poster dibuat otomatis (SVG) ke uploads/event/, bukan poster resmi siapa pun.
 *  - Harga/kuota hanya perkiraan wajar menurut jenis acara dan skala venue.
 *
 * Aman diulang (idempotent): acara dicocokkan lewat nama + tanggal + lokasi, yang sudah ada dilewati.
 * Tidak menghapus apa pun, satu transaksi, default DRY RUN.
 *
 * Prasyarat: migration 20261205_perluas_kategori_event.sql sudah diterapkan.
 *
 *   node scripts/seedKategoriBaru.js            # dry run
 *   node scripts/seedKategoriBaru.js --apply    # tulis ke database + buat poster
 */
const { guessKota } = require('../utils/kotaEvent');
const { seedSampleEvents, makeTickets, MARKER } = require('./seedSampleEvents');

const pad = (n) => String(n).padStart(2, '0');
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);

// f = pengali harga dasar, s = porsi kapasitas (lihat makeTickets di seedSampleEvents.js).
const TIERS = {
  comedy: [
    { n: 'Presale Reguler', f: 0.8, s: 0.2 }, { n: 'Reguler Seating', f: 1.0, s: 0.45 },
    { n: 'Premium Front Row', f: 1.8, s: 0.2 }, { n: 'Paket Meet & Greet Komika', f: 2.8, s: 0.15 },
  ],
  fan: [
    { n: 'Reguler', f: 0.7, s: 0.4 }, { n: 'Premium Seat', f: 1.0, s: 0.3 },
    { n: 'VIP Soundcheck', f: 2.2, s: 0.2 }, { n: 'VVIP Foto & Tanda Tangan', f: 3.4, s: 0.1 },
  ],
  teater: [
    { n: 'Balkon', f: 0.7, s: 0.25 }, { n: 'Reguler Seating', f: 1.0, s: 0.5 },
    { n: 'Premium Front Row', f: 1.8, s: 0.15 }, { n: 'Paket Keluarga (4 Orang)', f: 3.4, s: 0.1 },
  ],
  olahraga: [
    { n: 'Tribun Ekonomi', f: 0.6, s: 0.4 }, { n: 'Tribun Utama', f: 1.0, s: 0.35 },
    { n: 'Tribun VIP', f: 2.2, s: 0.15 }, { n: 'VIP Box', f: 4.0, s: 0.1 },
  ],
  lari: [
    { n: 'Early Bird 5K', f: 0.8, s: 0.2 }, { n: 'Reguler 5K', f: 1.0, s: 0.3 },
    { n: 'Reguler 10K', f: 1.4, s: 0.3 }, { n: 'Half Marathon 21K', f: 2.2, s: 0.2 },
  ],
  workshop: [
    { n: 'Early Bird', f: 0.75, s: 0.3 }, { n: 'Reguler', f: 1.0, s: 0.5 }, { n: 'Paket + Materi & Alat', f: 1.6, s: 0.2 },
  ],
  seminar: [
    { n: 'Pelajar / Mahasiswa', f: 0.5, s: 0.3 }, { n: 'Umum', f: 1.0, s: 0.5 }, { n: 'Paket Networking', f: 2.0, s: 0.2 },
  ],
  pameran: [
    { n: 'Tiket Anak (di bawah 12 tahun)', f: 0.6, s: 0.15 }, { n: 'Tiket Harian', f: 1.0, s: 0.45 },
    { n: 'Pass 3 Hari', f: 2.2, s: 0.25 }, { n: 'Paket Keluarga (4 Orang)', f: 3.2, s: 0.15 },
  ],
  kuliner: [
    { n: 'Tiket Masuk', f: 1.0, s: 0.4 }, { n: 'Tiket + Voucher Makan', f: 2.2, s: 0.35 },
    { n: 'Tiket + Voucher Makan Premium', f: 4.5, s: 0.15 }, { n: 'VIP Tasting Session', f: 6.0, s: 0.1 },
  ],
};

// layout: arena | stadium | theater | club | null (null = FE menebak dari nama lokasi).
// Tiap baris: [judul, pelaku, genre artis, bio, lokasi, layout, 'YYYY-MM-DD', 'HH:MM', harga dasar, kapasitas, tiers, deskripsi]
const DATA = {
  'Stand-up Comedy': [
    ['Satu Mic Tiga Kota', 'Bagas Wiratama', 'Stand-up Comedy', 'Komika asal Bandung', 'Gedung Kesenian Jakarta, Jakarta', 'theater', '2026-12-19', '19:30', 150000, 450, 'comedy', 'Show tunggal komedi observasi tentang hidup di kota besar.'],
    ['Open Mic Gila Kerja', 'Citra Maheswari', 'Stand-up Comedy', 'Komika asal Jakarta', 'Dago Tea House, Bandung', 'club', '2027-01-09', '20:00', 90000, 300, 'comedy', 'Malam open mic dengan komika tamu dan sesi tanya jawab.'],
    ['Pulang Kampung Tour', 'Dimas Prakoso', 'Stand-up Comedy', 'Komika asal Yogyakarta', 'Taman Budaya Yogyakarta, Yogyakarta', 'theater', '2027-01-30', '19:30', 130000, 900, 'comedy', 'Tur tunggal tentang pulang kampung dan pertanyaan keluarga besar.'],
    ['Tertawa Dulu Baru Mikir', 'Elok Santoso', 'Stand-up Comedy', 'Komika asal Surabaya', 'Balai Pemuda, Surabaya', 'theater', '2027-02-20', '19:30', 120000, 700, 'comedy', 'Show komedi tunggal dengan materi baru satu jam penuh.'],
    ['Komika Nusantara Showcase', 'Farhan Nugraha', 'Stand-up Comedy', 'Komika asal Medan', 'Balai Sarbini, Jakarta', 'theater', '2027-03-13', '19:00', 200000, 1500, 'comedy', 'Showcase komika dari lima kota dalam satu malam.'],
  ],
  'Fan Meeting': [
    ['Hello Again Fan Meeting Jakarta', 'Kirana Prameswari', 'Fan Meeting', 'Penyanyi dan aktris asal Jakarta', 'Tennis Indoor Senayan, Jakarta', 'arena', '2026-12-20', '15:00', 450000, 5000, 'fan', 'Fan meeting dengan sesi bernyanyi, permainan, dan tanya jawab bersama penggemar.'],
    ['Dear Fans Asia Tour Bandung', 'Raka Anggara', 'Fan Meeting', 'Aktor dan penyanyi asal Bandung', 'Sasana Budaya Ganesha, Bandung', 'arena', '2027-01-16', '16:00', 400000, 4500, 'fan', 'Pertemuan dengan penggemar lengkap dengan sesi foto bersama.'],
    ['Seribu Terima Kasih Meet & Greet', 'Utari Hartono', 'Fan Meeting', 'Penyanyi asal Surabaya', 'Grand City Convention Hall, Surabaya', 'arena', '2027-02-06', '14:00', 350000, 4000, 'fan', 'Meet & greet perayaan lima tahun berkarya.'],
    ['Stage & Story Fan Meeting', 'Vino Kartika', 'Fan Meeting', 'Aktor asal Jakarta', 'Istora Senayan, Jakarta', 'arena', '2027-02-27', '17:00', 500000, 7000, 'fan', 'Cerita di balik layar dan sesi interaktif bersama penggemar.'],
    ['Sunset Fan Party', 'Wulan Cahyadi', 'Fan Meeting', 'Penyanyi asal Semarang', 'ICE BSD City, Tangerang', 'arena', '2027-03-20', '16:00', 450000, 10000, 'fan', 'Pesta penggemar dengan mini konser dan sesi tanda tangan.'],
  ],
  Teater: [
    ['Malam di Kota Tua', 'Teater Lintas Senja', 'Teater', 'Kelompok teater asal Jakarta', 'Gedung Kesenian Jakarta, Jakarta', 'theater', '2026-12-12', '19:30', 175000, 450, 'teater', 'Drama panggung tentang seorang penjaga museum dan kota yang melupakan sejarahnya.'],
    ['Sekar Jagad', 'Sanggar Tari Pelita', 'Tari', 'Sanggar tari asal Yogyakarta', 'Taman Ismail Marzuki, Jakarta', 'theater', '2027-01-15', '19:30', 150000, 800, 'teater', 'Pertunjukan tari kontemporer dengan iringan gamelan modern.'],
    ['Musikal Pulang', 'Panggung Cakrawala', 'Teater Musikal', 'Kelompok teater musikal asal Bandung', 'Gedung Merdeka, Bandung', 'theater', '2027-02-05', '19:00', 250000, 800, 'teater', 'Drama musikal keluarga dengan dua puluh lagu orisinal.'],
    ['Wayang Kontemporer: Rahwana Pulang', 'Dalang Muda Nusantara', 'Wayang', 'Kolektif dalang muda asal Solo', 'Werdhi Budaya Art Centre, Denpasar, Bali', 'theater', '2027-02-26', '19:30', 125000, 800, 'teater', 'Wayang kulit dengan visual multimedia dan musik hidup.'],
    ['Dongeng Cahaya', 'Teater Anak Semesta', 'Teater Anak', 'Kelompok teater anak asal Malang', 'Gedung Kesenian Gajayana, Malang', 'theater', '2027-03-14', '15:00', 100000, 600, 'teater', 'Pertunjukan boneka dan dongeng untuk keluarga.'],
  ],
  Olahraga: [
    ['Liga Nusantara: Garuda Jaya vs Naga Timur', 'Garuda Jaya FC', 'Sepak Bola', 'Klub sepak bola fiktif asal Jakarta', 'Stadion Madya Gelora Bung Karno, Jakarta', 'stadium', '2026-12-13', '19:00', 100000, 20000, 'olahraga', 'Laga liga sepak bola antar dua klub papan atas.'],
    ['Final Basket Nusantara 2027', 'Satria Bandung', 'Bola Basket', 'Klub bola basket fiktif asal Bandung', 'Indonesia Arena, Jakarta', 'arena', '2027-01-23', '18:30', 200000, 16000, 'olahraga', 'Pertandingan final liga bola basket musim 2027.'],
    ['Piala Merdeka Bulutangkis', 'Persatuan Bulutangkis Contoh', 'Bulutangkis', 'Penyelenggara turnamen fiktif', 'Istora Senayan, Jakarta', 'arena', '2027-02-13', '13:00', 125000, 7000, 'olahraga', 'Turnamen bulutangkis dengan nomor tunggal dan ganda.'],
    ['Surabaya Fun Run 10K', 'Komunitas Lari Bung Tomo', 'Lari', 'Komunitas lari fiktif asal Surabaya', 'Stadion Gelora Bung Tomo, Surabaya', 'stadium', '2027-03-07', '05:30', 175000, 3000, 'lari', 'Lari santai 5K, 10K, dan half marathon dengan finis di dalam stadion.'],
    ['Liga Voli Nusantara: Seri Palembang', 'Voli Sriwijaya Putri', 'Bola Voli', 'Klub bola voli fiktif asal Palembang', 'Jakabaring Sport City, Palembang', 'arena', '2027-03-27', '16:00', 90000, 8000, 'olahraga', 'Seri pertandingan liga bola voli putri dan putra.'],
  ],
  Workshop: [
    ['Workshop Fotografi Jalanan', 'Aditya Mahesa', 'Fotografi', 'Fotografer asal Jakarta', 'Taman Ismail Marzuki, Jakarta', null, '2026-12-14', '09:00', 250000, 60, 'workshop', 'Praktik memotret di ruang publik, dari komposisi sampai etika.'],
    ['Belajar Gitar Akustik dari Nol', 'Nadira Putri', 'Musik', 'Gitaris dan pengajar asal Bandung', 'Dago Tea House, Bandung', null, '2027-01-10', '13:00', 200000, 40, 'workshop', 'Kelas satu hari untuk pemula, gitar disediakan.'],
    ['Kriya Keramik Tangan', 'Sekar Lestari', 'Kriya', 'Perajin keramik asal Yogyakarta', 'Taman Budaya Yogyakarta, Yogyakarta', null, '2027-02-07', '10:00', 300000, 30, 'workshop', 'Membuat mangkuk dan cangkir dengan teknik pinch dan coil.'],
    ['Menulis Lirik Lagu', 'Hanif Permana', 'Penulisan', 'Penulis lagu asal Malang', 'Malang Creative Center, Malang', null, '2027-02-28', '13:00', 175000, 50, 'workshop', 'Dari ide, rima, sampai struktur bait dan reff.'],
    ['Ilustrasi Digital untuk Pemula', 'Gendis Maheswari', 'Seni Rupa', 'Ilustrator asal Semarang', 'Kota Lama, Semarang', null, '2027-03-21', '10:00', 275000, 40, 'workshop', 'Belajar dasar ilustrasi digital dengan tablet gambar.'],
  ],
  Seminar: [
    ['Musik dan Industri Kreatif 2027', 'Forum Kreatif Nusantara', 'Seminar', 'Penyelenggara seminar fiktif asal Jakarta', 'Jakarta Convention Center, Jakarta', 'arena', '2026-12-17', '09:00', 200000, 5000, 'seminar', 'Konferensi sehari tentang bisnis musik, hak cipta, dan distribusi digital.'],
    ['Talkshow: Karier di Dunia Hiburan', 'Himpunan Mahasiswa Komunikasi', 'Talkshow', 'Panitia talkshow kampus fiktif asal Depok', 'Balairung Universitas Indonesia, Depok', 'theater', '2027-01-21', '13:00', 75000, 1000, 'seminar', 'Talkshow bersama praktisi event, produser, dan manajer artis.'],
    ['Seminar Fotografi dan Hak Cipta', 'Asosiasi Fotografer Contoh', 'Seminar', 'Asosiasi fotografer fiktif asal Surabaya', 'Grand City Convention Hall, Surabaya', 'arena', '2027-02-11', '09:00', 150000, 1500, 'seminar', 'Membahas lisensi, kontrak, dan penetapan harga karya foto.'],
    ['Creative Summit Bandung', 'Komunitas Kreatif Bandung', 'Konferensi', 'Komunitas kreatif fiktif asal Bandung', 'Sasana Budaya Ganesha, Bandung', 'arena', '2027-03-04', '09:00', 250000, 4500, 'seminar', 'Dua jalur sesi untuk desainer, musisi, dan pembuat konten.'],
    ['Forum Event Organizer Sumatera', 'Asosiasi Event Contoh', 'Seminar', 'Asosiasi event organizer fiktif asal Medan', 'Medan International Convention Center, Medan', 'arena', '2027-03-25', '09:00', 175000, 4000, 'seminar', 'Berbagi praktik penjualan tiket, perizinan, dan keamanan acara.'],
  ],
  Pameran: [
    ['Pameran Poster Konser Indonesia', 'Kolektif Poster Nusantara', 'Pameran Seni', 'Kolektif seniman poster fiktif asal Jakarta', 'JIExpo Kemayoran, Jakarta', null, '2026-12-18', '10:00', 60000, 20000, 'pameran', 'Pameran poster gigs dan konser dari berbagai dekade.'],
    ['Jogja Art & Craft Expo', 'Paguyuban Kriya Yogyakarta', 'Ekspo', 'Paguyuban perajin fiktif asal Yogyakarta', 'Jogja Expo Center, Yogyakarta', null, '2027-01-22', '10:00', 40000, 5000, 'pameran', 'Ekspo kriya dengan lebih dari seratus stan perajin.'],
    ['Pop Culture Fair', 'Komunitas Kolektor Contoh', 'Pop Culture', 'Komunitas kolektor fiktif asal Tangerang', 'ICE BSD City, Tangerang', null, '2027-02-12', '10:00', 75000, 10000, 'pameran', 'Pameran mainan, komik, dan memorabilia musik.'],
    ['Pameran Foto: Wajah Panggung', 'Aditya Mahesa', 'Pameran Foto', 'Fotografer asal Jakarta', 'Grand City Convention Hall, Surabaya', null, '2027-03-05', '10:00', 50000, 4000, 'pameran', 'Foto panggung dan penonton dari sepuluh tahun terakhir.'],
    ['Makassar Creative Expo', 'Forum Ekonomi Kreatif Contoh', 'Ekspo', 'Forum ekonomi kreatif fiktif asal Makassar', 'Celebes Convention Center, Makassar', null, '2027-03-26', '10:00', 35000, 3500, 'pameran', 'Ekspo produk kreatif lokal dari desainer dan UMKM.'],
  ],
  Kuliner: [
    ['Festival Jajanan Nusantara', 'Komunitas Kuliner Nusantara', 'Festival Kuliner', 'Penyelenggara festival kuliner fiktif asal Jakarta', 'Ecovention Ancol, Jakarta', null, '2026-12-19', '11:00', 50000, 8000, 'kuliner', 'Seratus lapak jajanan tradisional dan modern dari seluruh Nusantara.'],
    ['Coffee & Roastery Day', 'Asosiasi Kopi Contoh', 'Kopi', 'Asosiasi kopi fiktif asal Bandung', 'Dago Tea House, Bandung', null, '2027-01-17', '10:00', 60000, 300, 'kuliner', 'Cupping, demo seduh manual, dan bazar biji kopi lokal.'],
    ['Pasar Malam Kebun Raya', 'Komunitas Pasar Rakyat', 'Pasar Jajanan', 'Penyelenggara pasar jajanan fiktif asal Bogor', 'Kebun Raya Bogor, Bogor', null, '2027-02-14', '16:00', 45000, 4000, 'kuliner', 'Pasar malam dengan jajanan, musik akustik, dan area piknik.'],
    ['Solo Street Food Festival', 'Paguyuban Kuliner Solo', 'Festival Kuliner', 'Paguyuban kuliner fiktif asal Surakarta', 'Benteng Vastenburg, Surakarta', null, '2027-03-06', '11:00', 40000, 8000, 'kuliner', 'Festival makanan kaki lima khas Solo dengan panggung musik.'],
    ['Bali Wine & Dine Sunset', 'Komunitas Gastronomi Bali', 'Wine & Dine', 'Komunitas gastronomi fiktif asal Bali', 'GWK Cultural Park, Badung, Bali', null, '2027-03-27', '16:00', 150000, 1500, 'kuliner', 'Sesi tasting dan makan malam di tepi tebing saat matahari terbenam.'],
  ],
};

/** Susun item sesuai bentuk yang dipakai seedSampleEvents (kategori, poster, artis, event, kategoriTiket). */
function buildItems() {
  const out = [];
  for (const [kategori, rows] of Object.entries(DATA)) {
    for (const [judul, pelaku, genre, bio, lokasi, layout, tgl, jam, base, kap, tierKey, desk] of rows) {
      const ms = Date.parse(`${tgl}T00:00:00Z`);
      out.push({
        kategori,
        poster: { jam: jam.replace(':', '.'), ms },
        artis: { nama: pelaku, genre, pakaiGenre: true, bio: `${bio}. ${MARKER}` },
        event: {
          nama_event: judul,
          deskripsi: `${desk} ${MARKER}`,
          tanggal: `${tgl}T${jam}:00+07:00`,
          lokasi,
          kota: guessKota(lokasi, { segmenAkhir: true }),
          venue_layout: layout,
          kategori_event: kategori,
          status: 'aktif',
        },
        kategoriTiket: makeTickets(TIERS[tierKey], base, kap),
      });
    }
  }
  out.sort((a, b) => a.poster.ms - b.poster.ms);
  out.forEach((o, i) => { o.event.image_url = `/uploads/event/contoh-baru-${pad(i + 1)}-${slug(o.event.nama_event)}.svg`; });
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  if (process.env.NODE_ENV === 'production' && !args.includes('--allow-production')) {
    console.error('NODE_ENV=production: seed dibatalkan. Tambahkan --allow-production jika memang disengaja.');
    process.exit(1);
  }
  const models = require('../models');
  try {
    await models.sequelize.authenticate();
    console.log(apply ? 'MODE APPLY: data akan ditulis.\n' : 'MODE DRY RUN: tidak ada yang ditulis (pakai --apply untuk menulis).\n');
    const s = await seedSampleEvents(models, { apply, events: buildItems() });
    console.log(`\nRingkasan: event baru ${s.event}, artis baru ${s.artis}, kategori tiket baru ${s.kategori}, dilewati ${s.dilewati}, poster dibuat ${s.poster}.` + (apply ? '' : ' (dry run, belum ditulis)'));
  } catch (error) {
    console.error('Seed gagal, tidak ada perubahan database yang disimpan:', error.message);
    process.exitCode = 1;
  } finally {
    await models.sequelize.close();
  }
}

if (require.main === module) main();

module.exports = { buildItems, TIERS };
