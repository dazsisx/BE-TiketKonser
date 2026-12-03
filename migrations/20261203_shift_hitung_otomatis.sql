  -- Tutup shift otomatis: petugas boleh menutup shift TANPA menghitung uang di laci.
  -- Hanya MENAMBAH satu kolom. Tidak mengubah/menghapus data yang ada. Aman diulang.
  -- Jalankan sekali di Supabase (SQL editor) SEBELUM menjalankan backend versi ini (setelah 20261202_shift_kasir.sql).
  --
  -- hitung_otomatis = TRUE  -> petugas tidak menghitung uang fisik; kas_tunai_hitung diisi = kas_tunai_sistem dan
  --                            selisih = 0 oleh sistem. Artinya "dicatat otomatis", BUKAN "terbukti pas".
  -- hitung_otomatis = FALSE -> petugas menghitung manual (perilaku lama); selisih nyata.
  ALTER TABLE shift_kasir
    ADD COLUMN IF NOT EXISTS hitung_otomatis BOOLEAN NOT NULL DEFAULT FALSE;
