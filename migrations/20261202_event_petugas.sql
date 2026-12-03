-- Penugasan petugas loket (admin_offline) ke event tertentu.
-- Hanya MEMBUAT tabel/indeks baru. Tidak mengubah atau menghapus data yang ada. Aman diulang.
-- Jalankan sekali di Supabase (SQL editor) SEBELUM menjalankan backend versi ini.
--
-- Aturan akses (diterapkan backend, bukan di database):
--   * admin             : semua event.
--   * admin_offline     : hanya event yang ditugaskan kepadanya.
--   * event yang BELUM punya petugas satu pun dianggap terbuka untuk semua admin_offline
--     (kompatibel dengan perilaku lama). Ubah dengan env OFFLINE_EVENT_TANPA_PETUGAS=tertutup.
-- Tabel ini sengaja kosong saat dibuat, jadi setelah migrasi semua event tetap terbuka sampai admin menugaskan petugas.

CREATE TABLE IF NOT EXISTS event_petugas (
  id           SERIAL PRIMARY KEY,
  event_id     INTEGER NOT NULL REFERENCES events(id) ON UPDATE CASCADE ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id)  ON UPDATE CASCADE ON DELETE CASCADE,
  dibuat_oleh  INTEGER          REFERENCES users(id)  ON UPDATE CASCADE ON DELETE SET NULL,
  dibuat_pada  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Satu petugas hanya sekali per event.
CREATE UNIQUE INDEX IF NOT EXISTS uq_event_petugas_event_user
  ON event_petugas (event_id, user_id);

-- Mencari "event apa saja milik petugas X".
CREATE INDEX IF NOT EXISTS event_petugas_user_idx
  ON event_petugas (user_id);
