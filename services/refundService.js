// services/refundService.js
// Pembatalan pesanan yang SUDAH LUNAS dan pengembalian dananya. Dipakai refund online (admin), void offline yang sudah lunas,
// dan notifikasi refund dari Midtrans. Pesanan yang dibatalkan memakai konvensi yang sama dengan void offline:
// status_bayar = 'ditolak' + dibatalkan_pada terisi (laporan/dashboard lama yang hanya menghitung 'lunas' otomatis tidak ikut menghitungnya).
//
// refund_status:
//   tunai    uang dikembalikan tunai di loket (tercatat di kas shift petugas)
//   menunggu refund ke gateway diminta tetapi belum terkonfirmasi -> admin bisa coba lagi
//   manual   gateway tidak bisa mengembalikan dana (mis. metode bayar tidak mendukung) atau pembayaran manual -> admin
//            mengembalikan dana lewat cara lain lalu menandai "selesai"
//   berhasil dana sudah kembali ke pembeli
const { sequelize, Pesanan, KategoriTiket, Tiket } = require('../models');
const { refundTransaction, getTransactionStatus, isConfigured } = require('./midtransService');
const { catat, catatAman, rupiah } = require('./auditService');

const httpError = (status, message) => {
  const err = new Error(message);
  err.status = status;
  return err;
};

// Satu refund penuh per pesanan. Kunci ini dikirim ke Midtrans supaya permintaan ulang tidak menggandakan refund.
const kunciRefund = (pesananId) => `RF-${pesananId}`;

const validasiAlasan = (alasan) => {
  const teks = typeof alasan === 'string' ? alasan.trim() : '';
  if (teks.length < 3 || teks.length > 200) {
    throw httpError(400, 'Alasan pembatalan/refund wajib diisi (3-200 karakter).');
  }
  return teks;
};

/**
 * Batalkan pesanan lunas: kuota kembali, semua tiket dibatalkan (QR tidak lolos scan), status jadi 'ditolak',
 * dan status refund dicatat. HARUS dipanggil di dalam transaksi `t` yang sudah mengunci baris pesanan (FOR UPDATE).
 * Tiket yang sudah dipindai/digunakan membuat pembatalan ditolak (409).
 * @param refundStatus 'tunai' | 'menunggu' | 'manual' | 'berhasil'
 * @param aktorId      id user pelaku, atau null untuk aksi sistem (notifikasi Midtrans)
 */
const batalkanPesananLunas = async (pesanan, t, { aktorId, alasan, refundStatus, refundCatatan = null }) => {
  const terpakai = await Tiket.count({ where: { pesanan_id: pesanan.id, status: 'terpakai' }, transaction: t });
  if (terpakai > 0) {
    throw httpError(409, 'Tiket sudah dipindai/digunakan, transaksi tidak bisa dibatalkan.');
  }

  const kategori = await KategoriTiket.findByPk(pesanan.kategori_tiket_id, { transaction: t, lock: t.LOCK.UPDATE });
  if (kategori) {
    await kategori.update({ terjual: Math.max(0, kategori.terjual - pesanan.jumlah) }, { transaction: t });
  }
  await Tiket.update(
    { status: 'dibatalkan' },
    { where: { pesanan_id: pesanan.id, status: 'aktif' }, transaction: t }
  );

  const sekarang = new Date();
  await pesanan.update(
    {
      status_bayar: 'ditolak',
      dibatalkan_oleh: aktorId,
      dibatalkan_pada: sekarang,
      alasan_batal: alasan,
      refund_status: refundStatus,
      refund_jumlah: pesanan.total_harga,
      refund_oleh: aktorId,
      // 'tunai' dan 'berhasil' = uang sudah kembali saat ini juga
      refund_pada: refundStatus === 'tunai' || refundStatus === 'berhasil' ? sekarang : null,
      refund_catatan: refundCatatan,
    },
    { transaction: t }
  );
};

// Pesanan yang refund-nya sedang dikirim ke gateway oleh proses ini. Mencegah klik ganda mengirim dua permintaan
// bersamaan (yang kedua bisa ditolak Midtrans karena refund_key sama dan salah dicatat sebagai "manual").
// Berlaku per proses server; satu server (kondisi saat ini) sudah cukup.
const sedangDikirim = new Set();

// ---------------------------------------------------------------------------------------------
// Kirim refund ke Midtrans untuk pesanan dengan refund_status 'menunggu'. Dipanggil SETELAH transaksi pembatalan
// commit (jangan menahan kunci baris selama menunggu jaringan). Aman dipanggil berulang.
// Mengembalikan pesanan terbaru.
// ---------------------------------------------------------------------------------------------
const prosesRefundGateway = async (pesananId, sumber) => {
  const pesanan = await Pesanan.findByPk(pesananId);
  if (!pesanan || pesanan.refund_status !== 'menunggu') return pesanan;
  if (sedangDikirim.has(pesanan.id)) return pesanan;
  sedangDikirim.add(pesanan.id);
  try {
    return await kirimRefundGateway(pesanan, sumber);
  } finally {
    sedangDikirim.delete(pesanan.id);
  }
};

const kirimRefundGateway = async (pesanan, sumber) => {
  const catatHasil = (ringkasan, sesudah) =>
    catatAman(sumber, {
      aksi: 'pesanan.refund_gateway',
      entitas: 'pesanan',
      entitas_id: pesanan.id,
      ringkasan,
      sebelum: { refund_status: 'menunggu' },
      sesudah,
    });

  const simpan = async (nilai, ringkasan) => {
    await pesanan.update(nilai);
    await catatHasil(ringkasan, { refund_status: nilai.refund_status, refund_ref: nilai.refund_ref ?? null });
    return pesanan;
  };

  if (!isConfigured()) {
    await pesanan.update({ refund_catatan: 'Payment gateway belum dikonfigurasi. Coba lagi setelah dikonfigurasi, atau kembalikan dana manual.' });
    return pesanan;
  }

  // 1) Cek kondisi pembayaran di Midtrans: refund mungkin sudah dilakukan lewat dashboard Midtrans,
  //    atau pembayaran memang tidak pernah tercatat di Midtrans (mis. pesanan disetujui manual oleh admin).
  let status;
  try {
    status = await getTransactionStatus(pesanan.gateway_order_id);
  } catch (error) {
    await pesanan.update({ refund_catatan: `Status pembayaran belum bisa dicek: ${error.message}. Coba lagi.` });
    return pesanan;
  }

  const sudahRefund =
    status &&
    (status.transaction_status === 'refund' ||
      (status.transaction_status === 'partial_refund' && Number(status.refund_amount) >= Number(pesanan.total_harga)));
  if (sudahRefund) {
    return simpan(
      {
        refund_status: 'berhasil',
        refund_pada: new Date(),
        refund_ref: kunciRefund(pesanan.id),
        refund_catatan: 'Payment gateway mencatat transaksi ini sudah di-refund.',
        payment_status: status.transaction_status,
      },
      `Refund pesanan #${pesanan.id} terkonfirmasi di payment gateway (${rupiah(pesanan.total_harga)})`
    );
  }

  const adaDana = status && (status.transaction_status === 'settlement' || status.transaction_status === 'capture');
  if (!adaDana) {
    const kondisi = status ? status.transaction_status : 'tidak dikenal';
    return simpan(
      {
        refund_status: 'manual',
        refund_catatan: `Payment gateway tidak mencatat pembayaran yang berhasil untuk pesanan ini (status: ${kondisi}), jadi tidak ada dana yang bisa dikembalikan lewat payment gateway. Pastikan dulu apakah pembeli memang sudah membayar, lalu tandai selesai.`,
      },
      `Refund pesanan #${pesanan.id} perlu ditangani manual: payment gateway tidak mencatat pembayaran (status ${kondisi})`
    );
  }

  // 2) Minta refund
  const hasil = await refundTransaction(pesanan.gateway_order_id, {
    refundKey: kunciRefund(pesanan.id),
    amount: pesanan.total_harga,
    reason: pesanan.alasan_batal,
  });

  if (hasil.ok) {
    return simpan(
      {
        refund_status: 'berhasil',
        refund_pada: new Date(),
        refund_ref: hasil.ref,
        refund_catatan: null,
        payment_status: 'refund',
      },
      `Refund pesanan #${pesanan.id} disetujui payment gateway (${rupiah(pesanan.total_harga)})`
    );
  }
  if (hasil.definitif) {
    return simpan(
      {
        refund_status: 'manual',
        refund_catatan: `Payment gateway menolak refund otomatis: ${hasil.pesan} Kembalikan dana lewat dashboard payment gateway atau cara lain, lalu tandai selesai.`,
      },
      `Refund pesanan #${pesanan.id} ditolak payment gateway, perlu manual: ${hasil.pesan}`
    );
  }
  // belum jelas: tetap 'menunggu', bisa dicoba lagi
  await pesanan.update({ refund_catatan: `${hasil.pesan} Coba lagi beberapa saat lagi.` });
  return pesanan;
};

// ---------------------------------------------------------------------------------------------
// Refund pesanan ONLINE yang sudah lunas (dipanggil admin). Jika pesanan sudah dibatalkan dan refund-nya masih 'menunggu',
// pemanggilan yang sama mengulang permintaan ke gateway.
// ---------------------------------------------------------------------------------------------
const ajukanRefundOnline = async (pesananId, { alasan, req }) => {
  let ulang = false;

  await sequelize.transaction(async (t) => {
    const pesanan = await Pesanan.findByPk(pesananId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!pesanan) throw httpError(404, 'Pesanan tidak ditemukan.');
    if (pesanan.order_type === 'offline') {
      throw httpError(400, 'Pesanan offline dibatalkan lewat menu loket (Riwayat transaksi), bukan dari sini.');
    }

    if (pesanan.dibatalkan_pada) {
      if (pesanan.refund_status === 'menunggu') {
        ulang = true;
        return;
      }
      throw httpError(409, 'Pesanan ini sudah dibatalkan.');
    }
    if (pesanan.status_bayar !== 'lunas') {
      throw httpError(
        409,
        pesanan.status_bayar === 'pending'
          ? 'Pesanan ini belum dibayar, jadi tidak ada yang perlu di-refund. Gunakan "Tolak" untuk menutupnya.'
          : 'Hanya pesanan yang sudah lunas yang bisa di-refund.'
      );
    }

    const teksAlasan = validasiAlasan(alasan);
    // Pembayaran lewat Midtrans -> refund lewat gateway; pembayaran manual (bukti transfer lama) -> dikembalikan manual.
    const lewatGateway = Boolean(pesanan.gateway_order_id);
    const sebelum = { status_bayar: pesanan.status_bayar };

    await batalkanPesananLunas(pesanan, t, {
      aktorId: req.user.id,
      alasan: teksAlasan,
      refundStatus: lewatGateway ? 'menunggu' : 'manual',
      refundCatatan: lewatGateway ? null : 'Pembayaran manual (bukan payment gateway): kembalikan dana lewat transfer lalu tandai selesai.',
    });

    await catat(
      req,
      {
        aksi: 'pesanan.refund',
        entitas: 'pesanan',
        entitas_id: pesanan.id,
        ringkasan: `Refund pesanan #${pesanan.id} senilai ${rupiah(pesanan.total_harga)} (${pesanan.jumlah} tiket). Alasan: ${teksAlasan}`,
        sebelum,
        sesudah: { status_bayar: 'ditolak', refund_status: pesanan.refund_status },
      },
      { transaction: t }
    );
  });

  if (ulang) {
    await catatAman(req, {
      aksi: 'pesanan.refund_ulang',
      entitas: 'pesanan',
      entitas_id: Number(pesananId),
      ringkasan: `Mencoba ulang refund ke gateway untuk pesanan #${pesananId}`,
    });
  }

  return prosesRefundGateway(pesananId, req);
};

// ---------------------------------------------------------------------------------------------
// Admin menandai refund 'menunggu'/'manual' sudah selesai (dana sudah dikembalikan lewat cara lain).
// ---------------------------------------------------------------------------------------------
const tandaiRefundSelesai = async (pesananId, { referensi, catatan, req }) => {
  const ref = typeof referensi === 'string' ? referensi.trim() : '';
  if (ref.length < 3 || ref.length > 100) {
    throw httpError(400, 'Referensi pengembalian dana wajib diisi (3-100 karakter), mis. nomor transfer atau ID refund payment gateway.');
  }
  const cat = typeof catatan === 'string' ? catatan.trim().slice(0, 300) : '';

  return sequelize.transaction(async (t) => {
    const pesanan = await Pesanan.findByPk(pesananId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!pesanan) throw httpError(404, 'Pesanan tidak ditemukan.');
    if (!pesanan.dibatalkan_pada || !['menunggu', 'manual'].includes(pesanan.refund_status)) {
      throw httpError(409, 'Pesanan ini tidak sedang menunggu penyelesaian refund.');
    }

    const sebelum = { refund_status: pesanan.refund_status };
    await pesanan.update(
      {
        refund_status: 'berhasil',
        refund_pada: new Date(),
        refund_oleh: req.user.id,
        refund_ref: ref,
        refund_catatan: cat || null,
      },
      { transaction: t }
    );
    await catat(
      req,
      {
        aksi: 'pesanan.refund_selesai',
        entitas: 'pesanan',
        entitas_id: pesanan.id,
        ringkasan: `Refund pesanan #${pesanan.id} (${rupiah(pesanan.total_harga)}) ditandai selesai. Referensi: ${ref}`,
        sebelum,
        sesudah: { refund_status: 'berhasil', refund_ref: ref },
      },
      { transaction: t }
    );
    return pesanan;
  });
};

// ---------------------------------------------------------------------------------------------
// Notifikasi Midtrans bertipe refund / partial_refund (sudah lolos verifikasi tanda tangan & nominal).
//   * refund penuh pada pesanan yang sudah kita batalkan -> refund_status jadi 'berhasil'
//   * refund penuh yang dilakukan lewat dashboard Midtrans pada pesanan yang MASIH lunas -> pesanan dibatalkan
//     (kuota kembali, tiket dibatalkan) supaya data kita tidak bertentangan dengan uang yang sudah keluar
//   * partial_refund -> hanya dicatat; tiket tidak diubah
// ---------------------------------------------------------------------------------------------
const tanganiNotifikasiRefund = async (pesananId, notifikasi) => {
  const penuh = notifikasi.transaction_status === 'refund';

  return sequelize.transaction(async (t) => {
    const pesanan = await Pesanan.findByPk(pesananId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!pesanan) return { hasil: 'tidak_ada' };

    if (!penuh) {
      await catat(
        null,
        {
          aksi: 'pesanan.refund_sebagian',
          entitas: 'pesanan',
          entitas_id: pesanan.id,
          ringkasan: `Payment gateway melaporkan refund SEBAGIAN untuk pesanan #${pesanan.id}. Tiket tidak diubah otomatis; periksa dashboard payment gateway.`,
          sesudah: { refund_amount: notifikasi.refund_amount ?? null },
        },
        { transaction: t }
      );
      return { hasil: 'sebagian' };
    }

    if (pesanan.dibatalkan_pada) {
      if (['menunggu', 'manual'].includes(pesanan.refund_status)) {
        const sebelum = { refund_status: pesanan.refund_status };
        await pesanan.update(
          {
            refund_status: 'berhasil',
            refund_pada: new Date(),
            refund_ref: pesanan.refund_ref || kunciRefund(pesanan.id),
            payment_status: 'refund',
          },
          { transaction: t }
        );
        await catat(
          null,
          {
            aksi: 'pesanan.refund_gateway',
            entitas: 'pesanan',
            entitas_id: pesanan.id,
            ringkasan: `Payment gateway mengonfirmasi refund pesanan #${pesanan.id} (${rupiah(pesanan.total_harga)})`,
            sebelum,
            sesudah: { refund_status: 'berhasil' },
          },
          { transaction: t }
        );
      }
      return { hasil: 'sinkron' };
    }

    if (pesanan.status_bayar !== 'lunas') return { hasil: 'abaikan' };

    try {
      await batalkanPesananLunas(pesanan, t, {
        aktorId: null,
        alasan: 'Refund penuh dilakukan lewat dashboard payment gateway',
        refundStatus: 'berhasil',
        refundCatatan: 'Refund dilakukan di luar aplikasi (dashboard payment gateway); dibatalkan otomatis oleh notifikasi payment gateway.',
      });
      await pesanan.update({ payment_status: 'refund', refund_ref: `MIDTRANS-${notifikasi.refund_chargeback_id ?? 'NOTIF'}` }, { transaction: t });
      await catat(
        null,
        {
          aksi: 'pesanan.refund_dashboard',
          entitas: 'pesanan',
          entitas_id: pesanan.id,
          ringkasan: `Pesanan #${pesanan.id} dibatalkan otomatis: payment gateway melaporkan refund penuh yang dilakukan di dashboard payment gateway (${rupiah(pesanan.total_harga)})`,
          sebelum: { status_bayar: 'lunas' },
          sesudah: { status_bayar: 'ditolak', refund_status: 'berhasil' },
        },
        { transaction: t }
      );
      return { hasil: 'dibatalkan' };
    } catch (error) {
      if (error.status !== 409) throw error;
      // Tiket sudah dipindai: pesanan tidak bisa dibatalkan, tetapi bentrokan ini harus terlihat oleh admin.
      await catat(
        null,
        {
          aksi: 'pesanan.refund_konflik',
          entitas: 'pesanan',
          entitas_id: pesanan.id,
          ringkasan: `PERLU DICEK: payment gateway melaporkan refund penuh pesanan #${pesanan.id}, tetapi tiketnya sudah dipindai sehingga pesanan tidak dibatalkan otomatis.`,
        },
        { transaction: t }
      );
      return { hasil: 'konflik' };
    }
  });
};

module.exports = {
  kunciRefund,
  validasiAlasan,
  batalkanPesananLunas,
  prosesRefundGateway,
  ajukanRefundOnline,
  tandaiRefundSelesai,
  tanganiNotifikasiRefund,
};
