# 🔧 Troubleshooting Midtrans - Lok-in

Panduan mengatasi masalah integrasi Midtrans payment gateway.

---

## ❌ Error 403: Access Denied

### Gejala
```
Midtrans status check failed: 403 { error: 'Access denied' }
kadaluarsakanJikaLewat: X Status pembayaran gagal dicek. Coba lagi sebentar.
```

Error ini muncul berulang-ulang di console backend.

### Penyebab

1. **Server Key Salah/Invalid**
   - Server key yang digunakan tidak sesuai dengan environment (sandbox vs production)
   - Server key expired atau dicabut dari dashboard Midtrans

2. **Environment Tidak Sesuai**
   - Menggunakan sandbox key tapi `MIDTRANS_IS_PRODUCTION=true`
   - Atau sebaliknya

3. **Kredensial Tidak Dikonfigurasi**
   - `MIDTRANS_SERVER_KEY` kosong atau tidak ada di `.env`

### Solusi

#### 1. Periksa File `.env`

Buka file `be/.env` dan pastikan:

```env
# Untuk Sandbox (Testing)
MIDTRANS_SERVER_KEY=SB-Mid-server-XXXXXXXXXXXXXXXX
MIDTRANS_IS_PRODUCTION=false

# Untuk Production (Live)
MIDTRANS_SERVER_KEY=Mid-server-XXXXXXXXXXXXXXXX
MIDTRANS_IS_PRODUCTION=true
```

**Penting:**
- Server key **SANDBOX** diawali dengan `SB-Mid-server-`
- Server key **PRODUCTION** diawali dengan `Mid-server-`

#### 2. Dapatkan Server Key yang Benar

**Sandbox (Testing):**
1. Login ke [Midtrans Sandbox Dashboard](https://dashboard.sandbox.midtrans.com/)
2. Buka menu **Settings** → **Access Keys**
3. Copy **Server Key**
4. Paste ke `.env` → `MIDTRANS_SERVER_KEY=`

**Production (Live):**
1. Login ke [Midtrans Dashboard](https://dashboard.midtrans.com/)
2. Buka menu **Settings** → **Access Keys**
3. Copy **Server Key**
4. Paste ke `.env` → `MIDTRANS_SERVER_KEY=`

#### 3. Pastikan Environment Sesuai

Jika menggunakan **Sandbox** key:
```env
MIDTRANS_IS_PRODUCTION=false
```

Jika menggunakan **Production** key:
```env
MIDTRANS_IS_PRODUCTION=true
```

#### 4. Restart Backend

Setelah mengubah `.env`, **WAJIB restart** server:

```bash
# Hentikan server (Ctrl+C)
# Kemudian jalankan lagi
npm start
```

#### 5. Test Koneksi

Coba buat pesanan baru dengan Midtrans:
1. Buka frontend
2. Pilih event dan tiket
3. Klik "Bayar dengan Midtrans"
4. Jika muncul Snap popup → **Berhasil** ✅
5. Jika error 403 lagi → Cek langkah berikutnya

---

## 🔄 Looping Error Tanpa Henti

### Gejala
Error yang sama muncul berkali-kali setiap menit:
```
Midtrans status check failed: 403 { error: 'Access denied' }
Midtrans status check failed: 403 { error: 'Access denied' }
Midtrans status check failed: 403 { error: 'Access denied' }
... (terus berulang)
```

### Penyebab
Service `pesananKadaluarsaService` mencoba cek status pembayaran ke Midtrans untuk pesanan yang masih pending, tapi kredensial salah sehingga terus gagal.

### Solusi

**Sudah diperbaiki!** ✅

Kode sudah diupdate untuk:
1. **Skip pesanan transfer manual** (tidak ada `gateway_order_id`)
2. **Handle error 403** dengan tidak retry terus-menerus
3. **Tutup pesanan otomatis** jika sudah lewat batas waktu

**Yang Perlu Dilakukan:**
1. Perbaiki kredensial Midtrans (lihat solusi di atas)
2. Restart backend
3. Error looping akan berhenti

---

## 🔍 Cek Koneksi Midtrans

### Manual Test via Postman/cURL

**Check Transaction Status:**
```bash
curl -X GET \
  https://api.sandbox.midtrans.com/v2/ORDER_ID/status \
  -H "Authorization: Basic BASE64_ENCODED_SERVER_KEY" \
  -H "Accept: application/json"
```

**Generate Base64 Server Key:**
```javascript
// Node.js
const serverKey = "SB-Mid-server-XXXXXXXXXXXXXXXX";
const encoded = Buffer.from(`${serverKey}:`).toString('base64');
console.log(encoded);
```

**Atau pakai online tool:**
https://www.base64encode.org/

Format input: `SB-Mid-server-XXXXXXXXXXXXXXXX:` (jangan lupa titik dua di akhir)

**Expected Response:**
- **200 OK** dengan data transaksi → Kredensial valid ✅
- **403 Forbidden** → Kredensial salah ❌
- **404 Not Found** → Order ID tidak ada (tapi kredensial valid)

---

## 📋 Checklist Troubleshooting

Gunakan checklist ini untuk debug masalah Midtrans:

### 1. Environment Variables
- [ ] `MIDTRANS_SERVER_KEY` ada di `.env`
- [ ] Server key diawali `SB-Mid-server-` (sandbox) atau `Mid-server-` (production)
- [ ] `MIDTRANS_IS_PRODUCTION` sesuai (false untuk sandbox, true untuk production)
- [ ] `FRONTEND_URL` sudah diisi (mis: `http://localhost:3000`)
- [ ] Sudah restart backend setelah ubah `.env`

### 2. Midtrans Dashboard
- [ ] Bisa login ke dashboard Midtrans
- [ ] Server key yang dicopy masih aktif (tidak expired)
- [ ] Environment dashboard sesuai dengan `.env` (sandbox vs production)

### 3. Network & Firewall
- [ ] Koneksi internet stabil
- [ ] Tidak ada firewall yang block `api.sandbox.midtrans.com` atau `api.midtrans.com`
- [ ] VPN tidak mengganggu koneksi (jika pakai)

### 4. Database
- [ ] Ada pesanan dengan `order_type='online'` dan `status_bayar='pending'`
- [ ] Pesanan punya `gateway_order_id` yang valid
- [ ] Tidak ada pesanan pending yang sudah lama (>24 jam) tanpa action

### 5. Backend Logs
- [ ] Cek log console saat buat pesanan baru
- [ ] Tidak ada error lain sebelum error Midtrans
- [ ] Service `pesananKadaluarsaService` berjalan normal

---

## 🛠️ Perbaikan yang Sudah Dilakukan

### 1. Skip Transfer Manual
Pesanan transfer manual (tanpa `gateway_order_id`) tidak perlu cek status ke Midtrans, langsung ditutup jika kadaluarsa.

**File:** `be/services/pesananKadaluarsaService.js`
```javascript
// Jika tidak ada gateway_order_id = transfer manual, langsung tutup
if (!pesanan.gateway_order_id) {
  await tutupTanpaBayar(pesanan.id, 'kadaluarsa');
  return 'kadaluarsa';
}
```

### 2. Handle Error 403
Error 403 (Access Denied) tidak di-retry terus-menerus, tapi di-skip dengan warning.

**File:** `be/services/pesananKadaluarsaService.js`
```javascript
catch (error) {
  // Jika error 403 = kredensial salah, skip cek Midtrans
  if (error.status === 403 || error.message.includes('Access denied')) {
    console.warn(`⚠️ Midtrans 403, skip cek status`);
    // Tutup pesanan jika sudah lewat waktu
    if (umurMenit >= ONLINE_EXPIRY_MENIT + GRACE_MENIT) {
      await tutupTanpaBayar(pesanan.id, 'kadaluarsa');
      return 'kadaluarsa';
    }
    return 'tunggu';
  }
  throw error;
}
```

### 3. Error Message Lebih Jelas
Error 403 dari Midtrans sekarang memiliki message yang lebih deskriptif.

**File:** `be/services/midtransService.js`
```javascript
// Tangani 403 Access Denied secara khusus
if (response.status === 403) {
  const error = new Error('Access denied - kredensial Midtrans tidak valid');
  error.status = 403;
  throw error;
}
```

---

## 📞 Support

Jika masalah masih berlanjut setelah mengikuti semua langkah:

1. **Cek Midtrans Status:**
   - https://status.midtrans.com/
   - Pastikan service Midtrans tidak down

2. **Hubungi Support Midtrans:**
   - Email: support@midtrans.com
   - Live Chat di dashboard Midtrans
   - Sertakan screenshot error dan server key yang digunakan

3. **Disable Midtrans Sementara:**
   - Hapus/kosongkan `MIDTRANS_SERVER_KEY` di `.env`
   - Restart backend
   - Gunakan transfer manual untuk sementara

---

## 🎯 Best Practices

### Development (Sandbox)
```env
MIDTRANS_SERVER_KEY=SB-Mid-server-XXXXXXXXXXXXXXXX
MIDTRANS_IS_PRODUCTION=false
FRONTEND_URL=http://localhost:3000
ONLINE_PAYMENT_EXPIRY_MINUTES=15
```

### Production (Live)
```env
MIDTRANS_SERVER_KEY=Mid-server-XXXXXXXXXXXXXXXX
MIDTRANS_IS_PRODUCTION=true
FRONTEND_URL=https://lokin.id
ONLINE_PAYMENT_EXPIRY_MINUTES=30
```

**Jangan:**
- ❌ Hardcode server key di code
- ❌ Commit `.env` ke git (sudah ada di `.gitignore`)
- ❌ Gunakan sandbox key di production
- ❌ Share server key dengan orang lain

**Lakukan:**
- ✅ Simpan server key di `.env` yang tidak di-commit
- ✅ Gunakan environment yang sesuai
- ✅ Rotate key secara berkala dari dashboard Midtrans
- ✅ Monitor error log secara rutin

---

**Terakhir diperbarui:** Desember 2026  
**Versi:** 1.0
