-- Perluas jenis event: dari 4 kategori musik menjadi 12 kategori
-- (tambah Stand-up Comedy, Fan Meeting, Teater, Olahraga, Workshop, Seminar, Pameran, Kuliner).
-- Hanya mengganti CHECK constraint; tidak mengubah/menghapus data event yang sudah ada.
-- Aman diulang. Daftar nilai HARUS sama dengan utils/kategoriEvent.js (dijaga tests/kategoriEvent.test.js).
ALTER TABLE events
  DROP CONSTRAINT IF EXISTS chk_events_kategori_event;

ALTER TABLE events
  ADD CONSTRAINT chk_events_kategori_event
  CHECK (kategori_event IS NULL OR kategori_event IN (
    'Konser', 'Festival', 'Musik Live', 'Akustik',
    'Stand-up Comedy', 'Fan Meeting', 'Teater',
    'Olahraga',
    'Workshop', 'Seminar',
    'Pameran', 'Kuliner'
  ));
