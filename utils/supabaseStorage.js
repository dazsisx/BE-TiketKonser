const path = require('path');
const { createClient } = require('@supabase/supabase-js');

/**
 * Penyimpanan file upload (poster event, foto artis, bukti bayar) di Supabase Storage.
 * Sebelumnya file ditulis ke folder be/uploads di server/repo, sehingga tidak terlihat di komputer lain
 * sebelum di-pull. Sekarang file disimpan di bucket dan DB menyimpan URL publiknya (https://...).
 *
 * Env: SUPABASE_URL, SUPABASE_SECRET_KEY (atau SUPABASE_SERVICE_ROLE_KEY) — sama dengan upload avatar.
 *      Bucket per jenis file (harus sudah ada & publik, sesuai Supabase project):
 *        poster event  -> event-images   (SUPABASE_BUCKET_EVENT)
 *        foto artis    -> artist-images  (SUPABASE_BUCKET_ARTIS)
 *        bukti bayar   -> ticket-images  (SUPABASE_BUCKET_BUKTI_BAYAR)
 *      UPLOAD_DRIVER=local (opsional, hanya untuk development/test tanpa Supabase: simpan ke be/uploads seperti dulu).
 */
const BUCKETS = {
  event: () => process.env.SUPABASE_BUCKET_EVENT || 'event-images',
  artis: () => process.env.SUPABASE_BUCKET_ARTIS || 'artist-images',
  bukti_bayar: () => process.env.SUPABASE_BUCKET_BUKTI_BAYAR || 'ticket-images',
  lainnya: () => process.env.SUPABASE_BUCKET_BUKTI_BAYAR || 'ticket-images',
};

let client;
const ensured = new Map();

const bucketFor = (folder) => (BUCKETS[folder] || BUCKETS.lainnya)();
const allBuckets = () => [...new Set(Object.values(BUCKETS).map((f) => f()))];
const usesLocalDisk = () => process.env.UPLOAD_DRIVER === 'local';

const getClient = () => {
  if (client) return client;
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!process.env.SUPABASE_URL || !key) return null;
  client = createClient(process.env.SUPABASE_URL, key, { auth: { persistSession: false } });
  return client;
};

/** Untuk test: ganti client Supabase dengan tiruan (null = kembali ke client asli). */
const setClientForTest = (fake) => {
  client = fake || undefined;
  ensured.clear();
};

// Bucket sudah dibuat di Supabase; bila belum ada, dibuat sebagai bucket publik (dicek sekali per bucket).
const ensureBucket = (supabase, bucket) => {
  if (!ensured.has(bucket)) {
    ensured.set(bucket, (async () => {
      const { data } = await supabase.storage.getBucket(bucket);
      if (data) return;
      const { error } = await supabase.storage.createBucket(bucket, { public: true, fileSizeLimit: 5 * 1024 * 1024 });
      if (error && !/already exists|duplicate/i.test(error.message || '')) throw error;
    })().catch((error) => {
      ensured.delete(bucket);
      throw error;
    }));
  }
  return ensured.get(bucket);
};

/** Unggah buffer ke bucket sesuai jenis (folder: event | artis | bukti_bayar | lainnya). Mengembalikan URL publik. */
const uploadBuffer = async (folder, file) => {
  const supabase = getClient();
  if (!supabase) {
    throw new Error('Konfigurasi Supabase Storage belum lengkap (SUPABASE_URL / SUPABASE_SECRET_KEY).');
  }
  const bucket = bucketFor(folder);
  await ensureBucket(supabase, bucket);

  const ext = path.extname(file.originalname || '').toLowerCase();
  const objectPath = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
  const { error } = await supabase.storage.from(bucket).upload(objectPath, file.buffer, {
    contentType: file.mimetype,
    upsert: false,
    cacheControl: '31536000',
  });
  if (error) throw error;
  return supabase.storage.from(bucket).getPublicUrl(objectPath).data.publicUrl;
};

/** URL publik di salah satu bucket upload kita -> { bucket, objectPath }; selain itu (avatar, URL luar, path lokal) -> null. */
const parseStorageUrl = (stored) => {
  if (!stored || typeof stored !== 'string' || !process.env.SUPABASE_URL) return null;
  const root = `${process.env.SUPABASE_URL.replace(/\/+$/, '')}/storage/v1/object/public/`;
  if (!stored.startsWith(root)) return null;
  const [bucket, ...rest] = stored.slice(root.length).split('?')[0].split('/');
  if (!allBuckets().includes(bucket)) return null;
  const objectPath = decodeURIComponent(rest.join('/'));
  if (!objectPath || objectPath.includes('..')) return null;
  return { bucket, objectPath };
};

/** Hapus objek di bucket. Tidak pernah melempar error. @returns true bila permintaan hapus berhasil dikirim */
const removeStorageObject = async (stored) => {
  const parsed = parseStorageUrl(stored);
  const supabase = parsed && getClient();
  if (!parsed || !supabase) return false;
  try {
    const { error } = await supabase.storage.from(parsed.bucket).remove([parsed.objectPath]);
    if (error) throw error;
    return true;
  } catch (error) {
    console.warn(`Gagal menghapus file storage ${parsed.objectPath}: ${error.message}`);
    return false;
  }
};

module.exports = { uploadBuffer, parseStorageUrl, removeStorageObject, usesLocalDisk, bucketFor, getClient, setClientForTest };
