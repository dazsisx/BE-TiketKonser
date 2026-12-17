// Upload poster/foto/bukti bayar masuk ke Supabase Storage (bukan folder be/uploads) dan terhapus dari bucket.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

process.env.SUPABASE_URL = 'https://proj.supabase.co';
process.env.SUPABASE_SECRET_KEY = 'secret';
delete process.env.UPLOAD_DRIVER;
const storageUtil = require('../utils/supabaseStorage');
const { upload, uploadToStorage, handleUploadError } = require('../middleware/uploadMiddleware');
const { removeUploadFile, removeUploadFileIfUnused } = require('../utils/uploadPaths');

const ROOT = 'https://proj.supabase.co/storage/v1/object/public/';
const BASE = `${ROOT}event-images/`;
function fakeSupabase({ failUpload = false } = {}) {
  const calls = { upload: [], remove: [], createBucket: 0 };
  return {
    calls,
    storage: {
      getBucket: async () => ({ data: null, error: { message: 'not found' } }),
      createBucket: async (name, opt) => { calls.createBucket++; calls.bucketOpt = { name, ...opt }; return { error: null }; },
      from: (bucket) => ({
        upload: async (p, buf, opt) => { if (failUpload) return { error: new Error('boom') }; calls.upload.push({ bucket, p, size: buf.length, opt }); return { error: null }; },
        getPublicUrl: (p) => ({ data: { publicUrl: `https://proj.supabase.co/storage/v1/object/public/${bucket}/${p}` } }),
        remove: async (paths) => { calls.remove.push({ bucket, paths }); return { error: null }; },
      }),
    },
  };
}

async function postFile(baseUrl, route, filename, mime) {
  const form = new FormData();
  form.append('poster', new Blob([Buffer.from('fakeimage')], { type: mime }), filename);
  const res = await fetch(`${baseUrl}${route}`, { method: 'POST', body: form });
  return { status: res.status, body: await res.json() };
}

async function withApp(fn) {
  const app = express();
  const r = express.Router();
  r.post('/', upload.single('poster'), handleUploadError, uploadToStorage, (req, res) => res.json({ path: req.file && req.file.path, hasBuffer: !!(req.file && req.file.buffer) }));
  app.use('/api/event', r); app.use('/api/artis', r);
  const server = http.createServer(app).listen(0);
  try { await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}

test('upload masuk bucket Supabase, DB menerima URL publik, tidak menulis ke disk', async () => {
  const fake = fakeSupabase(); storageUtil.setClientForTest(fake);
  await withApp(async (url) => {
    const ev = await postFile(url, '/api/event', 'poster.PNG', 'image/png');
    assert.equal(ev.status, 200);
    assert.match(ev.body.path, /^https:\/\/proj\.supabase\.co\/storage\/v1\/object\/public\/event-images\/\d+-\d+\.png$/);
    assert.equal(ev.body.hasBuffer, false);
    const ar = await postFile(url, '/api/artis', 'f.jpg', 'image/jpeg');
    assert.match(ar.body.path, /\/artist-images\/\d+-\d+\.jpg$/);
  });
  assert.equal(fake.calls.upload.length, 2);
  assert.equal(fake.calls.upload[0].bucket, 'event-images');
  assert.equal(fake.calls.upload[1].bucket, 'artist-images');
  assert.equal(fake.calls.upload[0].opt.contentType, 'image/png');
  assert.equal(fake.calls.createBucket, 2); // bucket yang belum ada dibuat publik, sekali per bucket
  storageUtil.setClientForTest(null);
});

test('upload gagal ke storage -> 500, file tidak jatuh ke disk; file non-gambar ditolak', async () => {
  storageUtil.setClientForTest(fakeSupabase({ failUpload: true }));
  await withApp(async (url) => {
    const bad = await postFile(url, '/api/event', 'poster.png', 'image/png');
    assert.equal(bad.status, 500);
    assert.match(bad.body.message, /Gagal menyimpan file/);
    const notImg = await postFile(url, '/api/event', 'x.pdf', 'application/pdf');
    assert.equal(notImg.status, 400);
  });
  storageUtil.setClientForTest(null);
});

test('hapus file: URL bucket kita dihapus dari storage, URL lain/avatar/path lokal tidak disentuh', async () => {
  const fake = fakeSupabase(); storageUtil.setClientForTest(fake);
  assert.equal(await removeUploadFile(`${BASE}1-2.png`), true);
  assert.deepEqual(fake.calls.remove[0], { bucket: 'event-images', paths: ['1-2.png'] });
  assert.equal(await removeUploadFile(`${ROOT}avatars/1/a.png`), false); // bucket avatar bukan milik upload ini
  assert.equal(await removeUploadFile(`${ROOT}artist-images/9.png`), true);
  assert.equal(await removeUploadFile('https://example.com/p.jpg'), false);
  assert.equal(await removeUploadFile(`${BASE}../x`), false);
  assert.equal(fake.calls.remove.length, 2);

  assert.equal(await removeUploadFileIfUnused(`${BASE}3.png`, async () => true), false);  // masih dipakai event lain
  assert.equal(fake.calls.remove.length, 2);
  assert.equal(await removeUploadFileIfUnused(`${BASE}3.png`, async () => false), true);
  assert.equal(fake.calls.remove.length, 3);
  storageUtil.setClientForTest(null);
});
