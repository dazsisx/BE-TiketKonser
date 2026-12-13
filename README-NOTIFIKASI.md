# 🔔 Sistem Notifikasi - Lok-in

Dokumentasi lengkap sistem notifikasi real-time untuk user dan admin.

---

## 📋 Daftar Isi

1. [Fitur Notifikasi](#fitur-notifikasi)
2. [Jenis Notifikasi](#jenis-notifikasi)
3. [Database Schema](#database-schema)
4. [API Endpoints](#api-endpoints)
5. [Backend Implementation](#backend-implementation)
6. [Testing](#testing)

---

## 🎯 Fitur Notifikasi

### Untuk User (Pelanggan)
- ✅ Notifikasi saat pembayaran **diterima** admin
- ✅ Notifikasi saat pembayaran **ditolak** admin  
- ✅ Notifikasi saat pembayaran Midtrans **lunas otomatis**
- ✅ Notifikasi saat **refund selesai**

### Untuk Admin
- ✅ Notifikasi saat ada **pesanan baru** masuk (transfer manual)
- ✅ Badge counter notifikasi belum dibaca
- ✅ Daftar semua notifikasi dengan pagination

---

## 📊 Jenis Notifikasi

| Jenis | Trigger | Penerima | Icon | Warna |
|-------|---------|----------|------|-------|
| `pesanan_diterima` | Admin terima pembayaran | User pembeli | ✅ | Hijau |
| `pesanan_ditolak` | Admin tolak pembayaran | User pembeli | ❌ | Merah |
| `pesanan_baru` | User upload bukti transfer | Semua admin | 🔔 | Biru |
| `pembayaran_lunas` | Midtrans settlement | User pembeli | 🎉 | Hijau |
| `refund_selesai` | Admin selesaikan refund | User pembeli | 💰 | Kuning |

---

## 🗄️ Database Schema

### Tabel `notifikasi`

```sql
CREATE TABLE notifikasi (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  jenis VARCHAR(50) NOT NULL,
  judul VARCHAR(255) NOT NULL,
  pesan TEXT NOT NULL,
  link VARCHAR(500), -- URL untuk redirect saat notif diklik
  pesanan_id INTEGER REFERENCES pesanan(id) ON DELETE CASCADE,
  dibaca BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

### Indexes
```sql
CREATE INDEX idx_notifikasi_user_id ON notifikasi(user_id);
CREATE INDEX idx_notifikasi_dibaca ON notifikasi(dibaca);
CREATE INDEX idx_notifikasi_created_at ON notifikasi(created_at DESC);
CREATE INDEX idx_notifikasi_user_dibaca ON notifikasi(user_id, dibaca);
```

---

## 🔗 API Endpoints

### 1. GET `/api/notifikasi`
Ambil daftar notifikasi user (dengan pagination).

**Auth:** Required (user/admin)

**Query Parameters:**
- `limit` (number, default: 20) - Jumlah notifikasi per halaman
- `offset` (number, default: 0) - Offset pagination
- `belum_dibaca` (boolean) - Filter hanya notifikasi belum dibaca

**Response:**
```json
{
  "success": true,
  "data": [
    {
      "id": 1,
      "user_id": 5,
      "jenis": "pesanan_diterima",
      "judul": "✅ Pembayaran Diterima",
      "pesan": "Pembayaran Anda untuk KONSER SHEILA ON 7 telah diterima...",
      "link": "/pembelian/123",
      "pesanan_id": 123,
      "dibaca": false,
      "created_at": "2026-12-10T10:30:00Z",
      "pesanan": {
        "id": 123,
        "total_harga": 500000,
        "event": {
          "id": 10,
          "nama_event": "KONSER SHEILA ON 7",
          "poster": "/uploads/posters/..."
        }
      }
    }
  ],
  "total": 50,
  "limit": 20,
  "offset": 0
}
```

---

### 2. GET `/api/notifikasi/count`
Hitung jumlah notifikasi belum dibaca.

**Auth:** Required

**Response:**
```json
{
  "success": true,
  "count": 5
}
```

---

### 3. PUT `/api/notifikasi/:id/baca`
Tandai satu notifikasi sebagai sudah dibaca.

**Auth:** Required

**Response:**
```json
{
  "success": true,
  "message": "Notifikasi ditandai sebagai sudah dibaca",
  "data": {
    "id": 1,
    "dibaca": true,
    "updated_at": "2026-12-10T11:00:00Z"
  }
}
```

---

### 4. PUT `/api/notifikasi/baca-semua`
Tandai semua notifikasi user sebagai sudah dibaca.

**Auth:** Required

**Response:**
```json
{
  "success": true,
  "message": "Semua notifikasi ditandai sebagai sudah dibaca"
}
```

---

## 🔧 Backend Implementation

### Service: `notifikasiService.js`

#### Fungsi Utama

**1. `buatNotifikasi(options)`**
```javascript
await buatNotifikasi({
  userId: 5,
  jenis: 'pesanan_diterima',
  judul: '✅ Pembayaran Diterima',
  pesan: 'Pembayaran Anda telah diterima...',
  link: '/pembelian/123',
  pesananId: 123,
});
```

**2. `notifPesananDiterima(pesanan)`**
```javascript
// Otomatis dipanggil saat admin terima pesanan
await notifPesananDiterima(pesanan);
```

**3. `notifPesananDitolak(pesanan, alasan)`**
```javascript
// Otomatis dipanggil saat admin tolak pesanan
await notifPesananDitolak(pesanan, 'Bukti transfer tidak valid');
```

**4. `notifPesananBaru(pesanan)`**
```javascript
// Otomatis dipanggil saat user upload bukti transfer
// Kirim notifikasi ke SEMUA admin
await notifPesananBaru(pesanan);
```

**5. `notifPembayaranLunas(pesanan)`**
```javascript
// Otomatis dipanggil saat Midtrans settlement
await notifPembayaranLunas(pesanan);
```

---

### Integration Points

#### 1. Upload Bukti Transfer
**File:** `controllers/pesananController.js`
```javascript
// Setelah user upload bukti bayar
await pesanan.update({ bukti_bayar: req.file.path });

// Kirim notifikasi ke semua admin
await notifPesananBaru(pesanan);
```

#### 2. Verifikasi Admin
**File:** `controllers/pesananController.js`
```javascript
// Setelah admin verifikasi (terima/tolak)
if (aksi === 'setujui') {
  await notifPesananDiterima(pesanan);
} else {
  await notifPesananDitolak(pesanan, catatan);
}
```

#### 3. Midtrans Webhook
**File:** `controllers/pesananController.js`
```javascript
// Saat Midtrans settlement
if (status === 'settlement' && pesanan.order_type === 'online') {
  await notifPembayaranLunas(pesanan);
}
```

---

## 🧪 Testing

### 1. Run Migration
```bash
psql -U postgres -d your_database -f migrations/20261210_notifikasi.sql
```

### 2. Restart Backend
```bash
npm start
```

### 3. Test Scenarios

#### Scenario A: Transfer Manual

**Step 1: User Upload Bukti**
```bash
POST /api/pesanan/123/bayar
# Upload file bukti transfer
```

**Expected:**
- ✅ Admin dapat notifikasi "Pesanan Baru Masuk"
- ✅ Badge counter admin bertambah

**Step 2: Admin Terima Pesanan**
```bash
PATCH /api/pesanan/123/verifikasi
{
  "aksi": "setujui"
}
```

**Expected:**
- ✅ User dapat notifikasi "Pembayaran Diterima"
- ✅ Badge counter user bertambah

#### Scenario B: Midtrans

**Step 1: User Bayar via Midtrans**
```bash
POST /api/pesanan
# Buat pesanan baru
```

**Step 2: Midtrans Settlement**
```bash
POST /api/pesanan/webhook/midtrans
# Webhook dari Midtrans
```

**Expected:**
- ✅ User dapat notifikasi "Pembayaran Berhasil"
- ✅ Status pesanan langsung lunas

---

### 4. Test API Endpoints

#### Get Notifikasi
```bash
GET /api/notifikasi?limit=10&offset=0
Authorization: Bearer <token>
```

#### Count Belum Dibaca
```bash
GET /api/notifikasi/count
Authorization: Bearer <token>
```

#### Tandai Dibaca
```bash
PUT /api/notifikasi/1/baca
Authorization: Bearer <token>
```

#### Tandai Semua Dibaca
```bash
PUT /api/notifikasi/baca-semua
Authorization: Bearer <token>
```

---

## 📝 Notes

### Cleanup Otomatis
Notifikasi lama (>30 hari dan sudah dibaca) dihapus otomatis oleh fungsi `hapusNotifikasiLama()`.

**Implementasi (opsional):**
```javascript
// Di app.js, tambahkan cron job
const { hapusNotifikasiLama } = require('./services/notifikasiService');

// Jalankan setiap hari jam 2 pagi
setInterval(async () => {
  const now = new Date();
  if (now.getHours() === 2 && now.getMinutes() === 0) {
    await hapusNotifikasiLama();
  }
}, 60 * 1000); // Cek setiap menit
```

### Performance Considerations
- Index database sudah dioptimalkan untuk query cepat
- Pagination wajib digunakan untuk daftar notifikasi
- Notifikasi lama di-cleanup secara berkala

### Security
- Semua endpoint notifikasi butuh autentikasi
- User hanya bisa akses notifikasinya sendiri
- Admin bisa terima notifikasi dari semua pesanan

---

## 🚀 Next Steps

Setelah backend siap:
1. ✅ Run migration `20261210_notifikasi.sql`
2. ✅ Restart backend
3. ⏳ Implementasi frontend (komponen notifikasi)
4. ⏳ Real-time update (polling atau WebSocket)

---

**Dibuat:** 10 Desember 2026  
**Version:** 1.0
