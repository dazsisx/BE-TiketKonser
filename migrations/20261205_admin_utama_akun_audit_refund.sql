-- Admin utama: manajemen akun, catatan audit, pencatat penyetuju pembayaran, dan alur refund.
-- Hanya MENAMBAH kolom/tabel/indeks. Tidak menghapus data dan TIDAK mengubah tipe ENUM status_bayar.
-- Aman diulang. Jalankan sekali di Supabase (SQL editor) SEBELUM menjalankan backend versi ini.
--
-- 1) users: akun bisa dinonaktifkan (aktif), sesi lama bisa dicabut (token_valid_sejak), dan waktu login terakhir dicatat.
-- 2) pesanan: siapa yang menyetujui/menolak pembayaran (diverifikasi_*) dan status pengembalian dana (refund_*).
--    Pesanan yang dibatalkan tetap memakai status_bayar = 'ditolak' + dibatalkan_pada (sama dengan void offline).
--    refund_status: tunai (uang dikembalikan di loket) | menunggu (refund ke gateway belum terkonfirmasi)
--                   | manual (harus dikembalikan manual) | berhasil (dana sudah kembali ke pembeli).
-- 3) audit_log: catatan aktivitas admin/petugas. Baris tidak bisa diubah atau dihapus (trigger di bawah).

-- ===== users =====
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS aktif               BOOLEAN     NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS token_valid_sejak   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS terakhir_login_pada TIMESTAMPTZ;

-- ===== pesanan =====
ALTER TABLE pesanan
  ADD COLUMN IF NOT EXISTS diverifikasi_oleh   INTEGER REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS diverifikasi_pada   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS catatan_verifikasi  TEXT,
  ADD COLUMN IF NOT EXISTS refund_status       VARCHAR(20),
  ADD COLUMN IF NOT EXISTS refund_jumlah       NUMERIC(14,2),
  ADD COLUMN IF NOT EXISTS refund_oleh         INTEGER REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS refund_pada         TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refund_ref          VARCHAR(100),
  ADD COLUMN IF NOT EXISTS refund_catatan      TEXT;

ALTER TABLE pesanan DROP CONSTRAINT IF EXISTS chk_pesanan_refund_status;
ALTER TABLE pesanan
  ADD CONSTRAINT chk_pesanan_refund_status
  CHECK (refund_status IS NULL OR refund_status IN ('tunai', 'menunggu', 'manual', 'berhasil'));

-- Void offline yang sudah terjadi sebelum fitur ini hanya menampilkan "refund manual" di layar dan tidak tersimpan.
-- Isi retroaktif (hanya untuk pesanan yang pernah lunas = punya tiket): Midtrans -> 'manual' (admin tandai selesai
-- setelah dana dikembalikan), tunai -> 'tunai'. Hanya mengisi kolom yang masih kosong.
UPDATE pesanan p
   SET refund_status = CASE WHEN p.metode_bayar = 'midtrans' THEN 'manual' ELSE 'tunai' END,
       refund_jumlah = p.total_harga,
       refund_oleh   = p.dibatalkan_oleh,
       refund_pada   = CASE WHEN p.metode_bayar = 'midtrans' THEN NULL ELSE p.dibatalkan_pada END
 WHERE p.refund_status IS NULL
   AND p.dibatalkan_pada IS NOT NULL
   AND EXISTS (SELECT 1 FROM tiket t WHERE t.pesanan_id = p.id);

-- Antrean refund yang perlu ditindaklanjuti admin.
CREATE INDEX IF NOT EXISTS pesanan_refund_tertunda_idx
  ON pesanan (refund_status)
  WHERE refund_status IN ('menunggu', 'manual');

-- Laporan penjualan semua kanal (online + offline) per rentang tanggal / event.
CREATE INDEX IF NOT EXISTS pesanan_laporan_created_idx
  ON pesanan (created_at DESC)
  WHERE status_bayar = 'lunas' AND dibatalkan_pada IS NULL;

-- ===== audit_log =====
-- Tanpa foreign key ke users/pesanan/dll. sengaja: catatan audit harus tetap utuh walau akun atau datanya dihapus,
-- jadi nama pelaku disalin ke kolom user_nama pada saat kejadian.
CREATE TABLE IF NOT EXISTS audit_log (
  id          BIGSERIAL PRIMARY KEY,
  waktu       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  user_id     INTEGER,
  user_nama   VARCHAR(100),
  user_role   VARCHAR(20),
  aksi        VARCHAR(60)  NOT NULL,
  entitas     VARCHAR(40)  NOT NULL,
  entitas_id  INTEGER,
  ringkasan   TEXT         NOT NULL,
  sebelum     JSONB,
  sesudah     JSONB,
  ip          VARCHAR(64),
  user_agent  VARCHAR(255)
);

CREATE INDEX IF NOT EXISTS audit_log_waktu_idx    ON audit_log (waktu DESC, id DESC);
CREATE INDEX IF NOT EXISTS audit_log_user_idx     ON audit_log (user_id, waktu DESC);
CREATE INDEX IF NOT EXISTS audit_log_entitas_idx  ON audit_log (entitas, entitas_id, waktu DESC);
CREATE INDEX IF NOT EXISTS audit_log_aksi_idx     ON audit_log (aksi, waktu DESC);

-- Catatan audit hanya boleh ditambah: UPDATE dan DELETE ditolak database.
CREATE OR REPLACE FUNCTION audit_log_tolak_ubah() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log bersifat append-only: % ditolak', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_tolak_ubah_trg ON audit_log;
CREATE TRIGGER audit_log_tolak_ubah_trg
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_tolak_ubah();
