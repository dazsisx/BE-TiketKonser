-- Admin Offline: metode pembayaran, pembatalan transaksi (void), dan kunci anti-transaksi-ganda.
-- Hanya MENAMBAH kolom/indeks. Tidak mengubah/menghapus data lama dan TIDAK mengubah tipe ENUM status_bayar.
-- Aman diulang. Jalankan sekali di Supabase (SQL editor) SEBELUM menjalankan backend versi ini.
--
-- Transaksi yang dibatalkan memakai status_bayar = 'ditolak' (nilai yang sudah ada) + dibatalkan_pada terisi,
-- sehingga semua laporan/dashboard lama yang hanya menghitung status 'lunas' otomatis tidak ikut menghitungnya.

ALTER TABLE pesanan
  ADD COLUMN IF NOT EXISTS metode_bayar     VARCHAR(20),
  ADD COLUMN IF NOT EXISTS dibatalkan_oleh  INTEGER REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS dibatalkan_pada  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS alasan_batal     TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key  VARCHAR(64);

ALTER TABLE pesanan DROP CONSTRAINT IF EXISTS chk_pesanan_metode_bayar;
ALTER TABLE pesanan
  ADD CONSTRAINT chk_pesanan_metode_bayar
  CHECK (metode_bayar IS NULL OR metode_bayar IN ('tunai', 'midtrans'));

-- Satu petugas tidak bisa membuat dua transaksi dengan kunci yang sama (klik ganda / kirim ulang).
CREATE UNIQUE INDEX IF NOT EXISTS pesanan_idem_key_unique
  ON pesanan (dibuat_oleh, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Transaksi offline lama (sebelum ada kolom metode_bayar) semuanya dicatat tunai di loket.
UPDATE pesanan
   SET metode_bayar = 'tunai'
 WHERE order_type = 'offline' AND metode_bayar IS NULL;

CREATE INDEX IF NOT EXISTS pesanan_offline_dibuat_oleh_idx
  ON pesanan (dibuat_oleh, created_at DESC)
  WHERE order_type = 'offline';
