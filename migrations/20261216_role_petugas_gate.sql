-- Role baru: petugas_gate (petugas gerbang, hanya memindai tiket).
-- Kolom users.role di database berupa enum "user_role", jadi nilai baru harus ditambahkan dulu.
-- Aman diulang (IF NOT EXISTS). Jalankan sekali di Supabase (SQL editor) SEBELUM memakai backend versi ini.
-- Jalankan perintah ini sendiri (jangan digabung dalam satu transaksi dengan perintah lain).

ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'petugas_gate';
