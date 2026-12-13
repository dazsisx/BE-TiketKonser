-- Migration: Sistem Notifikasi untuk User dan Admin
-- Tanggal: 10 Desember 2026

-- Tabel notifikasi
CREATE TABLE IF NOT EXISTS notifikasi (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  jenis VARCHAR(50) NOT NULL, -- 'pesanan_diterima', 'pesanan_ditolak', 'pesanan_baru', 'pembayaran_lunas', dll
  judul VARCHAR(255) NOT NULL,
  pesan TEXT NOT NULL,
  link VARCHAR(500), -- URL untuk redirect saat notif diklik (mis: /pembelian/123 atau /admin/orders/123)
  pesanan_id INTEGER REFERENCES pesanan(id) ON DELETE CASCADE,
  dibaca BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Index untuk performa query notifikasi
CREATE INDEX idx_notifikasi_user_id ON notifikasi(user_id);
CREATE INDEX idx_notifikasi_dibaca ON notifikasi(dibaca);
CREATE INDEX idx_notifikasi_created_at ON notifikasi(created_at DESC);
CREATE INDEX idx_notifikasi_user_dibaca ON notifikasi(user_id, dibaca);

-- Trigger untuk update timestamp
CREATE OR REPLACE FUNCTION update_notifikasi_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_update_notifikasi_timestamp
BEFORE UPDATE ON notifikasi
FOR EACH ROW
EXECUTE FUNCTION update_notifikasi_timestamp();

-- Data awal (opsional untuk testing)
COMMENT ON TABLE notifikasi IS 'Tabel notifikasi untuk user dan admin';
COMMENT ON COLUMN notifikasi.jenis IS 'Jenis notifikasi: pesanan_diterima, pesanan_ditolak, pesanan_baru, pembayaran_lunas, refund_selesai';
COMMENT ON COLUMN notifikasi.link IS 'URL untuk redirect saat notifikasi diklik';
