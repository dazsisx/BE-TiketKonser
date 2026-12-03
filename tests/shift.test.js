// Shift kasir: rekonsiliasi kas tunai (selisih), Midtrans terpisah, satu shift terbuka, void lintas shift, hak akses.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mulai } = require('./helpers/setup');

let ctx, admin, P1, P2, ev, kat;
const jual = (cl, jumlah, metode = 'tunai', extra = {}) =>
  cl.post('/pesanan', { event_id: ev.id, kategori_tiket_id: kat.id, jumlah, nama_pembeli: 'Budi', metode_bayar: metode, ...extra });

test.before(async () => {
  ctx = await mulai('shift');
  const { f } = ctx;
  admin = await f.user('admin', 'Admin');
  P1 = await f.user('admin_offline', 'Petugas 1');
  P2 = await f.user('admin_offline', 'Petugas 2');
  ev = await f.event();
  kat = await f.kategori(ev, { harga: 50000, kuota: 500 });
});
test.after(async () => { await ctx.selesai(); });

let shift1, idA, idB, idC;

test('validasi buka shift, hanya admin_offline, satu shift terbuka per petugas (termasuk serentak)', async () => {
  const p1 = ctx.klien(P1), adm = ctx.klien(admin);
  assert.equal((await p1.get('/shift/saat-ini')).body.data.shift, null);
  for (const kas_awal of [undefined, '', -1, 'abc', 1e12, 100.123, true]) {
    assert.equal((await p1.post('/shift/buka', { kas_awal })).status, 400, String(kas_awal));
  }
  assert.equal((await adm.post('/shift/buka', { kas_awal: 0 })).status, 403);

  // penjualan SEBELUM shift dibuka: tidak boleh masuk rekonsiliasi shift
  assert.equal((await jual(p1, 1)).status, 201); // 50.000 tunai pra-shift

  // dua permintaan buka berbarengan → tepat satu berhasil
  const hasil = await Promise.all([p1.post('/shift/buka', { kas_awal: 500000 }), p1.post('/shift/buka', { kas_awal: 500000 })]);
  assert.deepEqual(hasil.map((r) => r.status).sort(), [201, 409]);
  assert.equal(await ctx.models.ShiftKasir.count({ where: { user_id: P1.id, ditutup_pada: null } }), 1);
  assert.equal((await p1.post('/shift/buka', { kas_awal: 1 })).status, 409);
  shift1 = hasil.find((r) => r.status === 201).body.data;
  assert.equal(shift1.kas_awal, 500000);
  assert.equal(shift1.status, 'terbuka');
});

test('rincian shift berjalan: tunai terpisah dari Midtrans; transaksi petugas lain & pra-shift tidak ikut', async () => {
  const p1 = ctx.klien(P1), p2 = ctx.klien(P2);
  // P1: a=100k (2 tiket), b=200k (4), c=150k (3) tunai; void b
  idA = (await jual(p1, 2)).body.data.id;
  idB = (await jual(p1, 4)).body.data.id;
  idC = (await jual(p1, 3)).body.data.id;
  assert.equal((await p1.post(`/pesanan/${idB}/batal`, { alasan: 'salah input kategori' })).status, 200);
  // P2 menjual tunai 250 ribu (bukan milik P1)
  assert.equal((await jual(p2, 5)).status, 201);
  // Midtrans lunas 100k (2 tiket) milik P1
  const mid = await jual(p1, 2, 'midtrans', { email_pembeli: 'a@b.c' });
  assert.equal(mid.status, 201, mid.teks);
  const pesananMid = await ctx.models.Pesanan.findByPk(mid.body.data.id);
  ctx.mock.status[pesananMid.gateway_order_id] = {
    transaction_status: 'settlement', fraud_status: 'accept', payment_type: 'qris',
    gross_amount: `${Number(pesananMid.total_harga).toFixed(2)}`, order_id: pesananMid.gateway_order_id,
  };
  const st = await p1.get(`/pesanan/${pesananMid.id}/status`);
  assert.equal(st.body.data.status_bayar ?? st.body.data.pesanan?.status_bayar, 'lunas', st.teks);
  // satu Midtrans lagi masih pending
  assert.equal((await jual(p1, 1, 'midtrans')).status, 201);

  const r = (await p1.get('/shift/saat-ini')).body.data.shift.rincian;
  // penjualan tunai kotor = 100k + 200k + 150k = 450k; pembatalan = 200k; seharusnya = 500k + 450k - 200k = 750k
  assert.equal(r.tunai.penjualan, 450000);
  assert.deepEqual(r.tunai.pembatalan, { transaksi: 1, nilai: 200000 });
  assert.equal(r.tunai.kas_awal, 500000);
  assert.equal(r.tunai.seharusnya, 750000);
  assert.equal(r.tunai.transaksi, 2); // a dan c (b void)
  assert.deepEqual(r.midtrans, { transaksi: 1, tiket: 2, pendapatan: 100000, menunggu: 1 });
});

test('tutup shift: validasi, catatan wajib bila selisih, selisih = hitung - sistem, tersimpan permanen', async () => {
  const p1 = ctx.klien(P1), p2 = ctx.klien(P2), adm = ctx.klien(admin);
  const url = `/shift/${shift1.id}/tutup`;
  // undefined/'' = tutup otomatis (diuji terpisah di bawah); nilai tidak valid tetap ditolak
  for (const kas_tunai_hitung of [-5, 'x', 12.345]) {
    assert.equal((await p1.post(url, { kas_tunai_hitung })).status, 400, String(kas_tunai_hitung));
  }
  // selisih -10.000 tanpa catatan → ditolak, shift tetap terbuka
  const tanpa = await p1.post(url, { kas_tunai_hitung: 740000 });
  assert.equal(tanpa.status, 400);
  assert.match(tanpa.body.message, /selisih/i);
  assert.equal((await ctx.models.ShiftKasir.findByPk(shift1.id)).ditutup_pada, null);

  // petugas lain tidak bisa menutup shift ini
  assert.equal((await p2.post(url, { kas_tunai_hitung: 750000 })).status, 404);

  // dua penutupan berbarengan → satu berhasil, satu 409
  const [x, y] = await Promise.all([
    p1.post(url, { kas_tunai_hitung: 740000, catatan: 'Uang kembalian kurang' }),
    p1.post(url, { kas_tunai_hitung: 740000, catatan: 'Uang kembalian kurang' }),
  ]);
  assert.deepEqual([x.status, y.status].sort(), [200, 409]);
  const ok = [x, y].find((r) => r.status === 200).body;
  assert.match(ok.message, /KURANG Rp 10\.000/);
  assert.equal(ok.data.kas_tunai_sistem, 750000);
  assert.equal(ok.data.kas_tunai_hitung, 740000);
  assert.equal(ok.data.selisih, -10000);
  assert.equal(ok.data.status, 'ditutup');

  // tersimpan di database dan tidak berubah oleh transaksi baru sesudah ditutup
  await jual(p1, 5);
  const baris = (await ctx.db.query('SELECT * FROM shift_kasir WHERE id=$1', [shift1.id])).rows[0];
  assert.equal(Number(baris.kas_tunai_sistem), 750000);
  assert.equal(Number(baris.selisih), -10000);
  assert.equal(baris.catatan, 'Uang kembalian kurang');
  const det = (await p1.get(`/shift/${shift1.id}`)).body.data;
  assert.equal(det.rincian.tunai.seharusnya, 750000); // penjualan setelah tutup tidak ikut jendela
  assert.equal(det.perbedaan_hitung_ulang, undefined);
  assert.equal((await p1.post(url, { kas_tunai_hitung: 1 })).status, 409); // sudah ditutup

  // petugas lain tak bisa melihat detailnya; admin bisa
  assert.equal((await p2.get(`/shift/${shift1.id}`)).status, 404);
  assert.equal((await adm.get(`/shift/${shift1.id}`)).status, 200);
});

test('selisih nol tidak butuh catatan; lebih dilaporkan LEBIH; pembatalan lintas shift mengurangi kas shift yang membatalkan', async () => {
  const p1 = ctx.klien(P1);
  // shift 2: kas awal 200k; void transaksi c (150k, dijual di shift 1) di shift ini → uang dikembalikan dari laci shift 2
  const s2 = (await p1.post('/shift/buka', { kas_awal: 200000 })).body.data;
  assert.equal((await p1.post(`/pesanan/${idC}/batal`, { alasan: 'pembeli batal' })).status, 200);
  const r = (await p1.get('/shift/saat-ini')).body.data.shift.rincian.tunai;
  assert.equal(r.penjualan, 0);
  assert.deepEqual(r.pembatalan, { transaksi: 1, nilai: 150000 });
  assert.equal(r.seharusnya, 50000); // 200k - 150k
  // shift 1 yang sudah ditutup tidak berubah
  assert.equal((await p1.get(`/shift/${shift1.id}`)).body.data.kas_tunai_sistem, 750000);

  const lebih = await p1.post(`/shift/${s2.id}/tutup`, { kas_tunai_hitung: 55000, catatan: 'ada uang tip' });
  assert.equal(lebih.status, 200);
  assert.match(lebih.body.message, /LEBIH Rp 5\.000/);
  assert.equal(lebih.body.data.selisih, 5000);

  // shift 3: pas → tidak perlu catatan
  const s3 = (await p1.post('/shift/buka', { kas_awal: 100000 })).body.data;
  await jual(p1, 2); // +100k
  const pas = await p1.post(`/shift/${s3.id}/tutup`, { kas_tunai_hitung: 200000 });
  assert.equal(pas.status, 200);
  assert.equal(pas.body.data.selisih, 0);
  assert.match(pas.body.message, /sesuai/i);
});

test('admin boleh menutup shift petugas (catatan wajib, tercatat); admin_offline lain tidak', async () => {
  const p2 = ctx.klien(P2), adm = ctx.klien(admin);
  const s = (await p2.post('/shift/buka', { kas_awal: 0 })).body.data;
  assert.equal((await adm.post(`/shift/${s.id}/tutup`, { kas_tunai_hitung: 0 })).status, 400); // tanpa catatan
  const ok = await adm.post(`/shift/${s.id}/tutup`, { kas_tunai_hitung: 1000000, catatan: 'petugas lupa tutup' });
  assert.equal(ok.status, 200);
  // P2 pernah menjual tunai 250 ribu (5 tiket × 50k) di test sebelumnya dan shift ini dibuka sesudahnya → sistem 0? cek manual:
  // penjualan P2 terjadi SEBELUM shift dibuka, jadi tidak ikut → sistem = 0, hitung 1.000.000 → selisih +1.000.000
  assert.equal(ok.body.data.kas_tunai_sistem, 0);
  assert.equal(ok.body.data.selisih, 1000000);
  assert.match(ok.body.data.catatan, /^\[Ditutup oleh admin Admin\] petugas lupa tutup$/);
});

test('daftar shift: petugas hanya miliknya; admin semua dengan filter dan ringkasan', async () => {
  const p1 = ctx.klien(P1), adm = ctx.klien(admin);
  const mine = (await p1.get('/shift')).body;
  assert.equal(mine.total, 3);
  assert.ok(mine.data.every((s) => s.user_id === P1.id));
  assert.equal((await p1.get(`/shift?user_id=${P2.id}`)).body.total, 3); // user_id diabaikan untuk petugas

  const semua = (await adm.get('/shift')).body;
  assert.equal(semua.total, 4);
  assert.equal(semua.data[0].petugas.nama, 'Petugas 2'); // terbaru dulu
  assert.deepEqual(
    { jumlah: semua.ringkasan.jumlah_shift, berselisih: semua.ringkasan.shift_berselisih, kurang: semua.ringkasan.total_kurang, lebih: semua.ringkasan.total_lebih },
    { jumlah: 4, berselisih: 3, kurang: -10000, lebih: 1005000 } // -10.000 | +5.000 | 0 | +1.000.000
  );
  assert.equal((await adm.get(`/shift?user_id=${P2.id}`)).body.total, 1);
  assert.equal((await adm.get('/shift?status=terbuka')).body.total, 0);
  assert.equal((await adm.get('/shift?status=ditutup&limit=2&page=2')).body.data.length, 2);
  assert.equal((await adm.get('/shift?status=aneh')).status, 400);
  assert.equal((await adm.get('/shift?dari=2000-01-01&sampai=2000-01-02')).body.total, 0);
  assert.equal((await adm.get('/shift/abc')).status, 404);
});

test('OFFLINE_WAJIB_SHIFT=true: penjualan petugas ditolak tanpa shift terbuka; admin tidak terpengaruh', async () => {
  process.env.OFFLINE_WAJIB_SHIFT = 'true';
  try {
    const p1 = ctx.klien(P1);
    assert.equal((await p1.get('/shift/saat-ini')).body.data.shift_wajib, true);
    const ditolak = await jual(p1, 1);
    assert.equal(ditolak.status, 403);
    assert.match(ditolak.body.message, /shift/i);
    await p1.post('/shift/buka', { kas_awal: 0 });
    assert.equal((await jual(p1, 1)).status, 201);
    assert.equal((await jual(ctx.klien(admin), 1)).status, 201);
  } finally {
    delete process.env.OFFLINE_WAJIB_SHIFT;
  }
  assert.equal((await ctx.klien(P2).get('/shift/saat-ini')).body.data.shift_wajib, false);
});

test('tutup shift otomatis: tanpa uang dihitung, hitung = sistem, selisih 0, ditandai otomatis; catatan opsional', async () => {
  const p2 = ctx.klien(P2), adm = ctx.klien(admin);
  const s = (await p2.post('/shift/buka', { kas_awal: 100000 })).body.data;
  assert.equal((await jual(p2, 2)).status, 201); // +100.000 tunai
  const tutup = await p2.post(`/shift/${s.id}/tutup`, {});
  assert.equal(tutup.status, 200);
  assert.equal(tutup.body.data.hitung_otomatis, true);
  assert.equal(tutup.body.data.kas_tunai_sistem, 200000);
  assert.equal(tutup.body.data.kas_tunai_hitung, 200000);
  assert.equal(tutup.body.data.selisih, 0);
  assert.match(tutup.body.message, /otomatis/);
  const baris = await ctx.models.ShiftKasir.findByPk(s.id);
  assert.equal(baris.hitung_otomatis, true);

  // dengan catatan opsional; dan perilaku manual lama tetap: hitung_otomatis false
  const s2 = (await p2.post('/shift/buka', { kas_awal: 0 })).body.data;
  const t2 = await p2.post(`/shift/${s2.id}/tutup`, { catatan: 'aman' });
  assert.equal(t2.body.data.catatan, 'aman');
  assert.equal(t2.body.data.hitung_otomatis, true);
  const s3 = (await p2.post('/shift/buka', { kas_awal: 0 })).body.data;
  const t3 = await p2.post(`/shift/${s3.id}/tutup`, { kas_tunai_hitung: 0 });
  assert.equal(t3.body.data.hitung_otomatis, false);
  // nilai tidak valid tetap ditolak (bukan dianggap otomatis)
  const s4 = (await p2.post('/shift/buka', { kas_awal: 0 })).body.data;
  assert.equal((await p2.post(`/shift/${s4.id}/tutup`, { kas_tunai_hitung: 'abc' })).status, 400);
  assert.equal((await p2.post(`/shift/${s4.id}/tutup`, { kas_tunai_hitung: -5 })).status, 400);
  await p2.post(`/shift/${s4.id}/tutup`, {});
  const list = await adm.get('/shift?status=ditutup&limit=50');
  assert.ok(list.body.ringkasan.shift_otomatis >= 3);
});
