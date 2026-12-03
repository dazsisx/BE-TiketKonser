-- Shift kasir: buka shift (kas awal) -> jual -> tutup shift (uang tunai dihitung vs sistem).
-- Hanya MEMBUAT tabel/indeks baru. Tidak mengubah atau menghapus data yang ada. Aman diulang.
-- Jalankan sekali di Supabase (SQL editor) SEBELUM menjalankan backend versi ini.
--
-- Definisi angka (dihitung backend dari tabel pesanan, hanya transaksi TUNAI milik petugas pada jendela shift):
--   kas_tunai_sistem = kas_awal + penjualan tunai (lunas, dibuat selama shift)
--                               - pembatalan tunai yang dilakukan petugas selama shift
--   selisih          = kas_tunai_hitung - kas_tunai_sistem   (negatif = uang kurang, positif = uang lebih)
-- kas_tunai_sistem / kas_tunai_hitung / selisih diisi saat shift ditutup dan menjadi catatan permanen.
-- Transaksi Midtrans tidak direkonsiliasi di sini (hanya ditampilkan terpisah oleh aplikasi).

CREATE TABLE IF NOT EXISTS shift_kasir (
  id                SERIAL PRIMARY KEY,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE,
  dibuka_pada       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ditutup_pada      TIMESTAMPTZ,
  kas_awal          NUMERIC(14,2) NOT NULL DEFAULT 0,
  kas_tunai_sistem  NUMERIC(14,2),
  kas_tunai_hitung  NUMERIC(14,2),
  selisih           NUMERIC(14,2),
  catatan           TEXT
);

ALTER TABLE shift_kasir DROP CONSTRAINT IF EXISTS chk_shift_kasir_kas_awal;
ALTER TABLE shift_kasir
  ADD CONSTRAINT chk_shift_kasir_kas_awal CHECK (kas_awal >= 0);

ALTER TABLE shift_kasir DROP CONSTRAINT IF EXISTS chk_shift_kasir_hitung;
ALTER TABLE shift_kasir
  ADD CONSTRAINT chk_shift_kasir_hitung CHECK (kas_tunai_hitung IS NULL OR kas_tunai_hitung >= 0);

-- Shift yang sudah ditutup harus punya ketiga angka rekonsiliasi; shift terbuka tidak boleh punya.
ALTER TABLE shift_kasir DROP CONSTRAINT IF EXISTS chk_shift_kasir_status;
ALTER TABLE shift_kasir
  ADD CONSTRAINT chk_shift_kasir_status CHECK (
    (ditutup_pada IS NULL     AND kas_tunai_sistem IS NULL     AND kas_tunai_hitung IS NULL     AND selisih IS NULL)
    OR
    (ditutup_pada IS NOT NULL AND kas_tunai_sistem IS NOT NULL AND kas_tunai_hitung IS NOT NULL AND selisih IS NOT NULL)
  );

-- Satu petugas hanya boleh punya SATU shift terbuka.
CREATE UNIQUE INDEX IF NOT EXISTS uq_shift_kasir_satu_terbuka
  ON shift_kasir (user_id)
  WHERE ditutup_pada IS NULL;

CREATE INDEX IF NOT EXISTS shift_kasir_user_dibuka_idx
  ON shift_kasir (user_id, dibuka_pada DESC);

CREATE INDEX IF NOT EXISTS shift_kasir_dibuka_idx
  ON shift_kasir (dibuka_pada DESC);
