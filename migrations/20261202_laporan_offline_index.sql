-- Indeks untuk laporan penjualan offline (agregasi di server per rentang tanggal / event / petugas).
-- Hanya MENAMBAH indeks. Tidak mengubah data. Aman diulang.

CREATE INDEX IF NOT EXISTS pesanan_offline_created_idx
  ON pesanan (created_at DESC)
  WHERE order_type = 'offline';

CREATE INDEX IF NOT EXISTS pesanan_offline_event_created_idx
  ON pesanan (event_id, created_at DESC)
  WHERE order_type = 'offline';
