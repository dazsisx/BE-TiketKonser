-- CRUD kategori event: daftar kategori pindah dari kode (utils/kategoriEvent.js) ke tabel kategori_event.
-- * events.kategori_event TETAP menyimpan label kategori (relasi lama dipertahankan); sekarang dijaga FK:
--     ON UPDATE CASCADE  -> mengganti nama kategori otomatis mengikuti semua acara yang memakainya
--     ON DELETE RESTRICT -> kategori yang masih dipakai acara tidak bisa terhapus (tidak ada relasi rusak)
-- * CHECK constraint chk_events_kategori_event (daftar tetap 12 nilai) diganti FK tersebut.
-- Tidak mengubah/menghapus data event. Aman diulang.
CREATE TABLE IF NOT EXISTS kategori_event (
  id        SERIAL PRIMARY KEY,
  slug      VARCHAR(60)  NOT NULL UNIQUE,
  label     VARCHAR(30)  NOT NULL UNIQUE,
  kelompok  VARCHAR(30)  NOT NULL,
  ikon      VARCHAR(40)  NOT NULL DEFAULT 'tag',
  tagline   VARCHAR(160) NOT NULL DEFAULT '',
  deskripsi TEXT         NOT NULL DEFAULT '',
  urutan    INTEGER      NOT NULL DEFAULT 0
);

INSERT INTO kategori_event (slug, label, kelompok, ikon, tagline, deskripsi, urutan) VALUES
  ('konser', 'Konser', 'musik', 'music', 'Satu panggung, satu nama, ribuan suara.', 'Tur artis dan show tunggal dengan kelas tiket bertingkat, dari tribun sampai barisan depan.', 1),
  ('festival', 'Festival', 'musik', 'party-popper', 'Banyak panggung, satu hari yang panjang.', 'Festival musik multi-artis dengan tiket terusan, early bird, dan paket VIP.', 2),
  ('musik-live', 'Musik Live', 'musik', 'mic-vocal', 'Dekat dengan panggung, dekat dengan bunyinya.', 'Pertunjukan band dan musisi di venue kecil sampai menengah: live house, teater, dan klub.', 3),
  ('akustik', 'Akustik', 'musik', 'guitar', 'Pelan, hangat, dan nyaris tanpa jarak.', 'Sesi akustik intim di tempat yang tenang, cocok untuk menikmati lirik dari dekat.', 4),
  ('stand-up-comedy', 'Stand-up Comedy', 'pertunjukan', 'laugh', 'Satu mikrofon, satu jam, perut sakit.', 'Show tunggal dan open mic komika dari berbagai kota, lengkap dengan tiket meja dan barisan depan.', 5),
  ('fan-meeting', 'Fan Meeting', 'pertunjukan', 'sparkles', 'Bertemu langsung, tanpa layar di antara kita.', 'Fan meeting dan meet & greet dengan paket soundcheck, foto bersama, dan tanda tangan.', 6),
  ('teater', 'Teater', 'pertunjukan', 'drama', 'Tirai naik, cerita dimulai.', 'Teater, drama musikal, tari, dan pertunjukan panggung dengan tempat duduk bernomor.', 7),
  ('olahraga', 'Olahraga', 'olahraga', 'trophy', 'Dukung dari tribun, rasakan sampai garis akhir.', 'Pertandingan liga, turnamen, dan event lari dengan tiket tribun dan paket peserta.', 8),
  ('workshop', 'Workshop', 'belajar', 'lightbulb', 'Datang bawa rasa penasaran, pulang bawa karya.', 'Kelas praktik singkat dengan kuota terbatas: musik, seni, kriya, fotografi, dan kreatif lainnya.', 9),
  ('seminar', 'Seminar', 'belajar', 'presentation', 'Dengar dari yang sudah menjalani.', 'Seminar, talkshow, dan konferensi dengan tiket pelajar, umum, dan paket networking.', 10),
  ('pameran', 'Pameran', 'gaya-hidup', 'frame', 'Jalan pelan-pelan, lihat lebih banyak.', 'Pameran seni, pop culture, dan ekspo dengan tiket harian, akhir pekan, dan terusan.', 11),
  ('kuliner', 'Kuliner', 'gaya-hidup', 'utensils', 'Datang lapar, pulang puas.', 'Festival makanan, wine & coffee tasting, dan pasar jajanan dengan tiket masuk plus voucher.', 12)
ON CONFLICT (slug) DO NOTHING;

ALTER TABLE events DROP CONSTRAINT IF EXISTS chk_events_kategori_event;

-- Acara yang labelnya tidak ada di master (tidak mungkin terjadi karena CHECK lama) dikosongkan agar FK dapat dipasang.
UPDATE events SET kategori_event = NULL
 WHERE kategori_event IS NOT NULL
   AND kategori_event NOT IN (SELECT label FROM kategori_event);

ALTER TABLE events DROP CONSTRAINT IF EXISTS fk_events_kategori_event;
ALTER TABLE events
  ADD CONSTRAINT fk_events_kategori_event
  FOREIGN KEY (kategori_event) REFERENCES kategori_event (label)
  ON UPDATE CASCADE ON DELETE RESTRICT;
