-- Notifikasi idempoten + penanda publikasi event. Aman dijalankan berulang kali.
ALTER TABLE events
  ADD COLUMN IF NOT EXISTS published_notified_at TIMESTAMPTZ NULL;

ALTER TABLE notifikasi
  ADD COLUMN IF NOT EXISTS dedupe_key VARCHAR(180) NULL;

CREATE UNIQUE INDEX IF NOT EXISTS notifikasi_dedupe_key_unique
  ON notifikasi (dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS notifikasi_user_created_idx
  ON notifikasi (user_id, created_at DESC);

COMMENT ON COLUMN events.published_notified_at IS
  'Waktu notifikasi publikasi event dikirim; mencegah notifikasi event baru duplikat.';
COMMENT ON COLUMN notifikasi.dedupe_key IS
  'Kunci idempoten untuk mencegah notifikasi aktivitas yang sama terkirim ulang.';