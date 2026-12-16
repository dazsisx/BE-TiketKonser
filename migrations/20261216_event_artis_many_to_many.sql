-- ===================================================================
-- Event-Artis Many-to-Many Relationship
-- ===================================================================
-- Satu event bisa punya banyak artis (Festival: multiple performers)
-- Satu artis bisa tampil di banyak event
-- event_artis adalah junction table untuk relationship many-to-many
-- ===================================================================

-- 1. Buat tabel event_artis (junction table)
CREATE TABLE IF NOT EXISTS event_artis (
  id SERIAL PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  artis_id INTEGER NOT NULL REFERENCES artis(id) ON DELETE CASCADE,
  urutan SMALLINT DEFAULT 0,
  -- urutan untuk sorting di UI (headliner = 0, supporting = 1, 2, ...)
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Unique constraint untuk prevent duplicate (event + artis combo)
ALTER TABLE event_artis 
  ADD CONSTRAINT uq_event_artis_event_artis 
  UNIQUE (event_id, artis_id);

CREATE INDEX IF NOT EXISTS idx_event_artis_event_id ON event_artis(event_id);
CREATE INDEX IF NOT EXISTS idx_event_artis_artis_id ON event_artis(artis_id);

-- 2. Ubah artist_id di events jadi nullable (backward compatibility)
ALTER TABLE events 
  ALTER COLUMN artist_id DROP NOT NULL;

-- 3. Migrate data existing: copy artist_id ke event_artis (skip yang NULL atau artis ga exist)
INSERT INTO event_artis (event_id, artis_id, urutan, created_at)
SELECT e.id, e.artist_id, 0, CURRENT_TIMESTAMP
FROM events e
WHERE e.artist_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM artis WHERE id = e.artist_id)
ON CONFLICT (event_id, artis_id) DO NOTHING;

-- 4. OPTIONAL: Drop artist_id column (uncomment kalo mau full migration)
-- ALTER TABLE events DROP COLUMN artist_id;
-- Untuk sekarang kita keep artist_id untuk backward compatibility,
-- tapi controller akan prioritas data dari event_artis.

COMMENT ON TABLE event_artis IS 'Junction table untuk relationship many-to-many antara events dan artis. Satu event bisa punya banyak artis (Festival), satu artis bisa tampil di banyak event.';
COMMENT ON COLUMN event_artis.urutan IS 'Urutan tampil artis di UI. 0 = headliner, 1+ = supporting acts. NULL = tidak ada urutan khusus.';
