// Laporan agregasi di server (SQL) dicocokkan dengan HITUNGAN MANUAL pada dataset tetap, termasuk batas hari WIB.
// Riwayat: pagination + filter di server.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mulai } = require('./helpers/setup');

let ctx, admin, P1, P2, E1, E2, K1, K2, K3;
let seq = 0;

// Buat pesanan offline lalu paksa created_at ke instan tertentu (UTC).
async function trx(o) {
  const p = await ctx.models.Pesanan.create({
    event_id: o.event.id, kategori_tiket_id: o.kat.id, jumlah: o.jumlah, total_harga: o.total,
    status_bayar: o.status, order_type: o.tipe || 'offline', metode_bayar: o.metode === undefined ? null : o.metode,
    nama_pembeli: o.nama || `Pembeli ${++seq}`, dibuat_oleh: o.petugas ? o.petugas.id : null,
    kode_tiket: `TKT-${String(++seq).padStart(8, '0')}`,
    dibatalkan_pada: o.batal ? new Date(o.at) : null, dibatalkan_oleh: o.batal ? o.petugas.id : null, alasan_batal: o.batal ? 'salah input' : null,
  });
  await ctx.db.query('UPDATE pesanan SET created_at = $1 WHERE id = $2', [o.at, p.id]);
  return p;
}

test.before(async () => {
  ctx = await mulai('laporan');
  const { f } = ctx;
  admin = await f.user('admin', 'Admin');
  P1 = await f.user('admin_offline', 'Petugas 1');
  P2 = await f.user('admin_offline', 'Petugas 2');
  E1 = await f.event({ nama_event: 'E1' });
  E2 = await f.event({ nama_event: 'E2' });
  K1 = await f.kategori(E1, { nama_kelas: 'K1', harga: 100000 });
  K2 = await f.kategori(E1, { nama_kelas: 'K2', harga: 150000 });
  K3 = await f.kategori(E2, { nama_kelas: 'K3', harga: 200000 });

  // WIB = UTC+7. Baris 1-2 dan 3-4 berada tepat di kedua sisi batas tengah malam WIB.
  await trx({ at: '2026-11-30T16:59:59Z', event: E1, kat: K1, jumlah: 2, total: 200000, metode: 'tunai', status: 'lunas', petugas: P1, nama: '=HYPERLINK("x")' }); // 11-30 WIB
  await trx({ at: '2026-11-30T17:00:00Z', event: E1, kat: K1, jumlah: 1, total: 100000, metode: 'tunai', status: 'lunas', petugas: P1 }); // 12-01 WIB
  await trx({ at: '2026-12-01T10:00:00Z', event: E1, kat: K2, jumlah: 3, total: 450000, metode: 'midtrans', status: 'lunas', petugas: P2 }); // 12-01
  await trx({ at: '2026-12-01T16:59:59.999Z', event: E2, kat: K3, jumlah: 1, total: 200000, metode: 'tunai', status: 'lunas', petugas: P2 }); // 12-01 23:59:59.999
  await trx({ at: '2026-12-01T17:00:00Z', event: E2, kat: K3, jumlah: 2, total: 400000, metode: 'midtrans', status: 'lunas', petugas: P1 }); // 12-02
  // BUKAN pendapatan:
  await trx({ at: '2026-12-01T12:00:00Z', event: E1, kat: K1, jumlah: 1, total: 100000, metode: 'tunai', status: 'ditolak', petugas: P1, batal: true }); // void
  await trx({ at: '2026-12-01T12:30:00Z', event: E1, kat: K2, jumlah: 1, total: 150000, metode: 'midtrans', status: 'pending', petugas: P2 });
  await trx({ at: '2026-12-01T13:00:00Z', event: E1, kat: K1, jumlah: 1, total: 100000, metode: 'midtrans', status: 'kadaluarsa', petugas: P2 });
  // transaksi offline lama tanpa metode (dianggap tunai) pada 12-02 10:00 WIB
  await trx({ at: '2026-12-02T03:00:00Z', event: E1, kat: K1, jumlah: 1, total: 100000, metode: null, status: 'lunas', petugas: P1 });
  // pesanan ONLINE lunas: tidak boleh ikut laporan offline
  await trx({ at: '2026-12-01T09:00:00Z', event: E1, kat: K1, jumlah: 5, total: 500000, metode: null, status: 'lunas', tipe: 'online' });
});
test.after(async () => { await ctx.selesai(); });

const laporan = async (user, qs = '') => {
  const r = await ctx.klien(user).get(`/laporan${qs}`);
  assert.equal(r.status, 200, r.teks);
  return r.body.data;
};
const jumlahkan = (rows, k) => rows.reduce((a, r) => a + r[k], 0);

test('total, per metode, per event, per kategori, per petugas, per hari, dibatalkan = hitungan manual (semua periode)', async () => {
  const d = await laporan(admin);
  assert.deepEqual(d.total, { transaksi: 6, tiket: 10, pendapatan: 1450000 });
  assert.deepEqual(d.per_metode, [
    { metode: 'tunai', transaksi: 4, tiket: 5, pendapatan: 600000 }, // 1,2,4 + transaksi lama tanpa metode
    { metode: 'midtrans', transaksi: 2, tiket: 5, pendapatan: 850000 },
  ]);
  assert.deepEqual(d.per_event.map((r) => [r.nama_event, r.transaksi, r.tiket, r.pendapatan]), [['E1', 4, 7, 850000], ['E2', 2, 3, 600000]]);
  assert.deepEqual(
    d.per_kategori.map((r) => [r.nama_kelas, r.transaksi, r.tiket, r.pendapatan]),
    [['K3', 2, 3, 600000], ['K2', 1, 3, 450000], ['K1', 3, 4, 400000]]
  );
  assert.deepEqual(d.per_petugas.map((r) => [r.nama, r.transaksi, r.tiket, r.pendapatan]), [['Petugas 1', 4, 6, 800000], ['Petugas 2', 2, 4, 650000]]);
  assert.deepEqual(d.per_hari.map((r) => [r.tanggal, r.transaksi, r.tiket, r.pendapatan]), [
    ['2026-12-02', 2, 3, 500000],
    ['2026-12-01', 3, 5, 750000],
    ['2026-11-30', 1, 2, 200000],
  ]);
  assert.deepEqual(d.dibatalkan, { transaksi: 1, tiket: 1, pendapatan: 100000 });
  // invarian: semua pemecahan menjumlah ke total (pesanan online, void, pending, kedaluwarsa tidak bocor)
  for (const key of ['per_metode', 'per_event', 'per_kategori', 'per_petugas', 'per_hari']) {
    assert.equal(jumlahkan(d[key], 'pendapatan'), d.total.pendapatan, key);
    assert.equal(jumlahkan(d[key], 'transaksi'), d.total.transaksi, key);
  }
});

test('batas hari dipotong menurut WIB (23:59:59 vs 00:00:00), bukan UTC', async () => {
  const hari = async (a, b) => (await laporan(admin, `?dari=${a}&sampai=${b}`)).total;
  assert.deepEqual(await hari('2026-11-30', '2026-11-30'), { transaksi: 1, tiket: 2, pendapatan: 200000 });
  assert.deepEqual(await hari('2026-12-01', '2026-12-01'), { transaksi: 3, tiket: 5, pendapatan: 750000 }); // termasuk 23:59:59.999 WIB
  assert.deepEqual(await hari('2026-12-02', '2026-12-02'), { transaksi: 2, tiket: 3, pendapatan: 500000 });
  assert.deepEqual(await hari('2026-12-01', '2026-12-02'), { transaksi: 5, tiket: 8, pendapatan: 1250000 });
  assert.deepEqual(await hari('2026-12-03', '2026-12-09'), { transaksi: 0, tiket: 0, pendapatan: 0 });
  // dari saja / sampai saja
  assert.equal((await laporan(admin, '?dari=2026-12-02')).total.pendapatan, 500000);
  assert.equal((await laporan(admin, '?sampai=2026-11-30')).total.pendapatan, 200000);
  // batal dihitung per hari WIB transaksi dibuat (12-01 21:00 WIB)
  assert.equal((await laporan(admin, '?dari=2026-12-01&sampai=2026-12-01')).dibatalkan.transaksi, 1);
  assert.equal((await laporan(admin, '?dari=2026-12-02&sampai=2026-12-02')).dibatalkan.transaksi, 0);
});

test('filter event_id dan petugas_id (admin)', async () => {
  assert.equal((await laporan(admin, `?event_id=${E2.id}`)).total.pendapatan, 600000);
  assert.equal((await laporan(admin, `?petugas_id=${P2.id}`)).total.pendapatan, 650000);
  const gabungan = await laporan(admin, `?event_id=${E1.id}&petugas_id=${P1.id}&dari=2026-12-01&sampai=2026-12-02`);
  assert.deepEqual(gabungan.total, { transaksi: 2, tiket: 2, pendapatan: 200000 }); // baris 2 dan transaksi lama
});

test('admin_offline hanya melihat miliknya, dan hanya pada event yang ditugaskan', async () => {
  const p1 = await laporan(P1);
  assert.deepEqual(p1.total, { transaksi: 4, tiket: 6, pendapatan: 800000 });
  assert.equal(p1.per_petugas.length, 1);
  assert.equal((await ctx.klien(P1).get(`/laporan?petugas_id=${P2.id}`)).status, 403);
  assert.equal((await laporan(P1, `?petugas_id=${P1.id}`)).total.pendapatan, 800000);

  // P2 ditugaskan ke E1 → P1 tak lagi boleh melihat E1; E2 tanpa petugas tetap terbuka
  await ctx.klien(admin).post(`/event/${E1.id}/petugas`, { user_id: P2.id });
  const setelah = await laporan(P1);
  assert.deepEqual(setelah.total, { transaksi: 1, tiket: 2, pendapatan: 400000 }); // hanya baris E2 milik P1
  assert.deepEqual(setelah.dibatalkan, { transaksi: 0, tiket: 0, pendapatan: 0 }); // void di E1 ikut tersembunyi
  assert.equal((await laporan(admin)).total.pendapatan, 1450000); // admin tak terpengaruh
  await ctx.klien(admin).delete(`/event/${E1.id}/petugas/${P2.id}?konfirmasi=1`);
});

test('parameter tidak valid → 400', async () => {
  const c = ctx.klien(admin);
  for (const qs of ['?dari=2026-02-31', '?dari=abc', '?sampai=2026/12/01', '?dari=2026-12-02&sampai=2026-12-01', '?event_id=abc', '?petugas_id=-1']) {
    assert.equal((await c.get(`/laporan${qs}`)).status, 400, qs);
  }
  assert.equal((await ctx.klien(null).get('/laporan')).status, 401);
  assert.equal((await ctx.klien(await ctx.f.user('pelanggan')).get('/laporan')).status, 403);
});

test('CSV: kolom "Metode bayar", hanya transaksi lunas, total cocok, proteksi rumus Excel, filter sama', async () => {
  const r = await ctx.klien(admin).get('/laporan/csv');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/csv/);
  assert.match(r.headers.get('content-disposition'), /attachment; filename="laporan-penjualan-offline-\d{4}-\d{2}-\d{2}\.csv"/);
  assert.ok(r.teks.startsWith('﻿'));
  const lines = r.teks.slice(1).split('\r\n');
  assert.equal(lines[0], '"No","Waktu","Kode tiket","Pembeli","Telepon","Email","Acara","Kategori","Jumlah","Total","Metode bayar","Status","Petugas"');
  assert.equal(lines.length - 1, 6); // 6 transaksi lunas; void/pending/kedaluwarsa/online tidak ikut
  // kolom: total (index 9) dijumlah = 1.450.000; metode (10) hanya Tunai/Midtrans; status (11) hanya lunas
  const cells = lines.slice(1).map((l) => l.match(/"((?:[^"]|"")*)"/g).map((c) => c.slice(1, -1).replace(/""/g, '"')));
  assert.equal(cells.reduce((a, c) => a + Number(c[9]), 0), 1450000);
  assert.deepEqual([...new Set(cells.map((c) => c[10]))].sort(), ['Non-tunai', 'Tunai']);
  assert.deepEqual([...new Set(cells.map((c) => c[11]))], ['lunas']);
  assert.ok(cells.some((c) => c[3] === `'=HYPERLINK("x")`), 'sel berawalan = diberi apostrof');
  assert.equal(cells.filter((c) => c[10] === 'Tunai').length, 4);

  const filtered = await ctx.klien(admin).get(`/laporan/csv?event_id=${E2.id}`);
  assert.equal(filtered.teks.slice(1).split('\r\n').length - 1, 2);
  assert.equal((await ctx.klien(admin).get('/laporan/csv?dari=nope')).status, 400);
  // petugas hanya mengunduh miliknya
  const p2 = await ctx.klien(P2).get('/laporan/csv');
  assert.equal(p2.teks.slice(1).split('\r\n').length - 1, 2);
});

// ---------------- riwayat: pagination + filter di server ----------------
test('riwayat: pagination server (total, halaman, urutan terbaru dulu, tanpa duplikat antar halaman)', async () => {
  const c = ctx.klien(admin);
  const h1 = (await c.get('/pesanan?limit=4&page=1')).body;
  const h2 = (await c.get('/pesanan?limit=4&page=2')).body;
  const h3 = (await c.get('/pesanan?limit=4&page=3')).body;
  assert.equal(h1.total, 9); // 9 transaksi offline (pesanan online tidak ikut)
  assert.equal(h1.total_halaman, 3);
  assert.deepEqual([h1.data.length, h2.data.length, h3.data.length], [4, 4, 1]);
  const ids = [...h1.data, ...h2.data, ...h3.data].map((p) => p.id);
  assert.equal(new Set(ids).size, 9);
  const waktu = [...h1.data, ...h2.data, ...h3.data].map((p) => new Date(p.createdAt).getTime());
  assert.deepEqual(waktu, [...waktu].sort((a, b) => b - a));
  assert.equal((await c.get('/pesanan?limit=1000')).body.limit, 200); // dibatasi 200
});

test('riwayat: filter status, metode, event, tanggal WIB, pencarian, kombinasi', async () => {
  const c = ctx.klien(admin);
  const q = async (qs) => (await c.get(`/pesanan?${qs}`)).body;
  assert.equal((await q('status=lunas')).total, 6);
  assert.equal((await q('status=dibatalkan')).total, 1);
  assert.equal((await q('status=pending')).total, 1);
  assert.equal((await q('status=kadaluarsa')).total, 1);
  assert.equal((await q('metode=midtrans')).total, 4); // 2 lunas + pending + kedaluwarsa
  assert.equal((await q('metode=tunai')).total, 5); // termasuk void tunai & transaksi lama tanpa metode
  assert.equal((await q(`event_id=${E2.id}`)).total, 2);
  assert.equal((await q('dari=2026-12-01&sampai=2026-12-01')).total, 6); // 2,3,4,void,pending,kedaluwarsa
  assert.equal((await q(`petugas_id=${P2.id}`)).total, 4);
  assert.equal((await q('q=HYPERLINK')).total, 1);
  assert.equal((await q('q=e2')).total, 2); // cocok nama event
  assert.equal((await q('q=%25')).total, 0); // % dibaca harfiah, bukan wildcard
  const satu = (await q('q=HYPERLINK')).data[0];
  assert.equal((await q(`q=${satu.id}`)).data.some((p) => p.id === satu.id), true); // cari ID
  assert.equal((await q('status=lunas&metode=tunai&dari=2026-12-01&sampai=2026-12-01')).total, 2); // baris 2 dan 4
  assert.equal((await c.get('/pesanan?status=aneh')).status, 400);
  assert.equal((await c.get('/pesanan?metode=aneh')).status, 400);
  assert.equal((await c.get('/pesanan?dari=bukan-tanggal')).status, 400);
  // petugas biasa tak bisa mengintip petugas lain lewat petugas_id (diabaikan; tetap miliknya)
  const mine = (await ctx.klien(P1).get(`/pesanan?petugas_id=${P2.id}&limit=200`)).body;
  assert.ok(mine.data.every((p) => p.dibuat_oleh === P1.id));
});
