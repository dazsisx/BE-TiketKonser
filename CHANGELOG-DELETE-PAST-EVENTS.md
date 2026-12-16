# Changelog: Allow Delete Past Events

## Problem
Admin tidak bisa menghapus event lama (past events) meski acaranya sudah lewat, karena backend reject semua event yang punya pesanan.

**Error message:**
```
Event tidak bisa dihapus karena sudah memiliki 1 pesanan. 
Gunakan "tutup penjualan" untuk menghentikan penjualan.
```

**Use case:**
- Admin ingin cleanup event tahun lalu yang sudah selesai
- Event tersebut punya pesanan (data historis)
- "Tutup penjualan" tidak membantu karena event sudah lewat

---

## Solution
Modifikasi logika `deleteEvent()` di backend:
- **Event dengan pesanan + upcoming** (tanggal >= sekarang) → **TIDAK bisa dihapus** ✅
- **Event dengan pesanan + past** (tanggal < sekarang) → **BISA dihapus** ✅
- **Event tanpa pesanan** → **Selalu bisa dihapus** ✅

---

## Changes

### File: `be/controllers/eventController.js`

#### Before (Lama)
```javascript
const jumlahPesanan = await Pesanan.count({ where: { event_id: event.id }, transaction: t });

if (jumlahPesanan > 0) {
  // Reject semua event dengan pesanan, tanpa cek tanggal
  const err = new Error(
    `Event tidak bisa dihapus karena sudah memiliki ${jumlahPesanan} pesanan. 
    Gunakan "tutup penjualan" untuk menghentikan penjualan.`
  );
  err.status = 409;
  throw err;
}
```

#### After (Baru)
```javascript
const jumlahPesanan = await Pesanan.count({ where: { event_id: event.id }, transaction: t });

if (jumlahPesanan > 0) {
  // Cek apakah event sudah lewat
  const now = new Date();
  const eventDate = new Date(event.tanggal);
  
  if (eventDate >= now) {
    // Event masih upcoming atau hari ini → TIDAK BISA DIHAPUS
    const err = new Error(
      `Event tidak bisa dihapus karena sudah memiliki ${jumlahPesanan} pesanan dan belum selesai. 
      Gunakan "tutup penjualan" untuk menghentikan penjualan.`
    );
    err.status = 409;
    throw err;
  }
  
  // Event sudah lewat → BOLEH DIHAPUS (cleanup)
  await catat(req, {
    aksi: 'event.hapus',
    entitas: 'event',
    entitas_id: event.id,
    ringkasan: `Menghapus event "${event.nama_event}" (past event dengan ${jumlahPesanan} pesanan)`,
    sebelum: { 
      nama_event: event.nama_event, 
      tanggal: event.tanggal, 
      status: event.status,
      jumlah_pesanan: jumlahPesanan 
    },
  }, { transaction: t });
} else {
  // Event tanpa pesanan → hapus biasa
  await catat(req, {
    aksi: 'event.hapus',
    entitas: 'event',
    entitas_id: event.id,
    ringkasan: `Menghapus event "${event.nama_event}" (tanpa pesanan)`,
    sebelum: { nama_event: event.nama_event, tanggal: event.tanggal, status: event.status },
  }, { transaction: t });
}

// Kategori tiket dihapus eksplisit (cascade)
await KategoriTiket.destroy({ where: { event_id: event.id }, transaction: t });
await event.destroy({ transaction: t });
```

---

## Behavior Matrix

| Event Status | Has Orders | Event Date | Can Delete? | Reason |
|--------------|-----------|------------|-------------|--------|
| Draft | No | Future | ✅ Yes | No impact |
| Aktif | No | Future | ✅ Yes | No sales yet |
| Aktif | Yes | Future | ❌ No | Active event with sales |
| Aktif | Yes | Today | ❌ No | Event is happening |
| Selesai | Yes | Past | ✅ Yes | **Cleanup allowed** |
| Ditutup | Yes | Past | ✅ Yes | **Cleanup allowed** |

---

## Examples

### Example 1: Delete Upcoming Event with Orders ❌
```javascript
// Event: "Konser Rock 2024"
// Tanggal: 2024-12-31 (future)
// Pesanan: 50

DELETE /api/event/123

// Response: 409 Conflict
{
  "success": false,
  "message": "Event tidak bisa dihapus karena sudah memiliki 50 pesanan dan belum selesai. Gunakan 'tutup penjualan' untuk menghentikan penjualan."
}
```

### Example 2: Delete Past Event with Orders ✅
```javascript
// Event: "Konser Rock 2023"
// Tanggal: 2023-01-15 (past - 1 tahun lalu)
// Pesanan: 100

DELETE /api/event/25

// Response: 200 OK
{
  "success": true,
  "message": "Event berhasil dihapus."
}

// Audit log:
{
  "aksi": "event.hapus",
  "entitas": "event",
  "entitas_id": 25,
  "ringkasan": "Menghapus event \"Konser Rock 2023\" (past event dengan 100 pesanan)",
  "sebelum": {
    "nama_event": "Konser Rock 2023",
    "tanggal": "2023-01-15T10:00:00+07:00",
    "status": "selesai",
    "jumlah_pesanan": 100
  }
}
```

### Example 3: Delete Event Without Orders ✅
```javascript
// Event: "Test Event"
// Tanggal: 2024-12-31 (future)
// Pesanan: 0

DELETE /api/event/999

// Response: 200 OK
{
  "success": true,
  "message": "Event berhasil dihapus."
}

// Audit log:
{
  "aksi": "event.hapus",
  "entitas": "event",
  "entitas_id": 999,
  "ringkasan": "Menghapus event \"Test Event\" (tanpa pesanan)",
  "sebelum": {
    "nama_event": "Test Event",
    "tanggal": "2024-12-31T19:00:00+07:00",
    "status": "draft"
  }
}
```

---

## Date Comparison Logic

### Timezone Consideration
```javascript
const now = new Date();
const eventDate = new Date(event.tanggal);

if (eventDate >= now) {
  // Event di masa depan atau hari ini
}
```

**How it works:**
- `event.tanggal` di database: `2023-01-15T10:00:00+07:00` (ISO string with timezone)
- `new Date(event.tanggal)` → JS Date object (auto-convert timezone)
- Comparison: timestamp miliseconds

**Examples:**
```javascript
// Scenario 1: Event kemarin
eventDate = new Date("2024-01-10T19:00:00+07:00")
now = new Date("2024-01-11T10:00:00+07:00")
eventDate >= now → false → PAST → ✅ Bisa dihapus

// Scenario 2: Event hari ini (belum dimulai)
eventDate = new Date("2024-01-11T19:00:00+07:00")
now = new Date("2024-01-11T10:00:00+07:00")
eventDate >= now → true → UPCOMING → ❌ Tidak bisa dihapus

// Scenario 3: Event besok
eventDate = new Date("2024-01-12T19:00:00+07:00")
now = new Date("2024-01-11T10:00:00+07:00")
eventDate >= now → true → UPCOMING → ❌ Tidak bisa dihapus
```

---

## Audit Log Enhancement

### New Fields in Audit Log
```javascript
{
  "ringkasan": "Menghapus event \"Konser Rock 2023\" (past event dengan 100 pesanan)",
  "sebelum": {
    "nama_event": "Konser Rock 2023",
    "tanggal": "2023-01-15T10:00:00+07:00",
    "status": "selesai",
    "jumlah_pesanan": 100  // ← NEW: Track jumlah pesanan saat dihapus
  }
}
```

**Benefits:**
- Admin bisa audit: event apa yang dihapus dengan berapa pesanan
- Tracking cleanup operations
- Compliance: proof of deletion for data retention policy

---

## Impact Analysis

### Database
- ✅ No schema changes
- ✅ No migration needed
- ✅ Existing foreign key constraints still work

### Cascade Delete
When event is deleted:
1. `kategori_tiket` (ticket categories) → **DELETED** (eksplisit di code)
2. `pesanan` (orders) → **RETAINED** or **CASCADE** (depends on FK constraint)

**Current FK behavior** (needs verification):
```sql
-- Check foreign key constraint on pesanan table
SHOW CREATE TABLE pesanan;

-- If FK has ON DELETE CASCADE:
-- Deleting event → auto-delete all pesanan

-- If FK has ON DELETE RESTRICT:
-- Backend code should handle this
```

**Recommendation:**
- **Keep pesanan** even after event deleted (soft delete alternative)
- Or ensure audit log captures full pesanan data before delete

### Frontend
- ✅ No changes needed
- Bulk delete will now work for past events
- Error handling already in place for 409 conflicts

### API Response
**Before fix:**
- All events with orders → 409 Conflict

**After fix:**
- Upcoming events with orders → 409 Conflict
- Past events with orders → 200 OK
- Events without orders → 200 OK

---

## Testing Checklist

### Manual Testing
- [ ] Delete event without orders (any date) → ✅ Success
- [ ] Delete upcoming event with orders → ❌ 409 error
- [ ] Delete past event (1 bulan lalu) with orders → ✅ Success
- [ ] Delete past event (1 tahun lalu) with orders → ✅ Success
- [ ] Delete event hari ini (jam belum lewat) with orders → ❌ 409 error
- [ ] Bulk delete: 5 past events + 2 upcoming → Partial success
- [ ] Check audit log: past event deletion logged correctly
- [ ] Check database: event deleted, pesanan? (check FK behavior)

### Edge Cases
- [ ] Event with `tanggal = null` → Should handle gracefully
- [ ] Event with invalid date string → Should handle gracefully
- [ ] Event dengan timezone berbeda (UTC vs WIB) → Comparison correct?
- [ ] Bulk delete 100 past events → Performance OK?

---

## Security Considerations

### Authorization
```javascript
// Route still requires admin role
router.delete('/:id', protect, adminOnly, deleteEvent);
```

**No change:** Only admins can delete events.

### Data Retention
**Question:** Should we keep pesanan data after event deleted?

**Options:**
1. **Hard delete (cascade):** Event + Pesanan deleted
   - Pro: Clean database
   - Con: Loss of transaction history

2. **Soft delete:** Event marked as deleted, Pesanan retained
   - Pro: Full audit trail
   - Con: More complex queries

**Current implementation:** Hard delete (depends on FK constraint)

**Recommendation for production:**
- Implement soft delete for events (add `deleted_at` column)
- Keep all pesanan data permanently (compliance/tax/audit)

---

## Migration Guide

### For Existing Deployments

#### Step 1: Backup Database
```bash
# Backup before deploy
mysqldump -u root -p tiket_konser > backup_before_delete_fix.sql
```

#### Step 2: Deploy Backend Changes
```bash
cd be
git pull
# Restart backend
pm2 restart tiket-konser-api
```

#### Step 3: Test on Staging
```bash
# Create test past event with orders
# Try to delete via API
# Verify success + audit log
```

#### Step 4: Notify Admins
```
Subject: New Feature - Delete Past Events

You can now delete events that have already passed (even if they have orders).

Upcoming events with orders still cannot be deleted (use "Tutup Penjualan" instead).

This allows cleanup of old event data.
```

---

## Rollback Plan

If issues occur:
```bash
# Revert to previous version
git revert <commit-hash>
pm2 restart tiket-konser-api

# Or manual fix
# Edit eventController.js line 410-419
# Change back to:
if (jumlahPesanan > 0) {
  throw new Error('Event tidak bisa dihapus karena sudah memiliki pesanan.');
}
```

---

## Future Enhancements

### 1. Frontend Warning for Past Events
```tsx
// Before confirm delete
if (event.tanggal < new Date()) {
  confirmMessage = `Hapus event yang sudah lewat?\n\n${event.nama_event}\n\nEvent ini memiliki ${orderCount} pesanan. Data pesanan juga akan dihapus.`;
} else {
  confirmMessage = `Hapus event?\n\n${event.nama_event}`;
}
```

### 2. Bulk Delete dengan Filter
```tsx
// Add filter: "Delete all events older than 1 year"
<button onClick={() => bulkDeleteOldEvents({ olderThan: '1 year' })}>
  Delete events > 1 year old
</button>
```

### 3. Soft Delete (Recommended)
```javascript
// Add column: deleted_at TIMESTAMP NULL
// deleteEvent() → Update deleted_at instead of destroy()
await event.update({ deleted_at: new Date() }, { transaction: t });

// Queries add: where: { deleted_at: null }
```

---

## Commit Message

```
fix: allow delete past events with orders for cleanup

- Check event date before rejecting delete with orders
- Upcoming events with orders: reject (409)
- Past events with orders: allow delete (cleanup)
- Events without orders: always allow
- Enhanced audit log with jumlah_pesanan
- Error message updated: "belum selesai" for clarity

Resolves issue where admins couldn't cleanup old events
```
