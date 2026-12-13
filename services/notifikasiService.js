// services/notifikasiService.js
// Service untuk membuat dan mengelola notifikasi user dan admin

const { Notifikasi, User, Pesanan, Event } = require('../models');
const { Op } = require('sequelize');
const { publishNotification } = require('./notificationStream');

/**
 * Buat notifikasi baru
 */
const buatNotifikasi = async ({ userId, jenis, judul, pesan, link, pesananId, dedupeKey }) => {
  try {
    if (dedupeKey) {
      const existing = await Notifikasi.findOne({ where: { dedupe_key: dedupeKey } });
      if (existing) return existing;
    }
    const notifikasi = await Notifikasi.create({
      user_id: userId,
      jenis,
      judul,
      pesan,
      link,
      pesanan_id: pesananId || null,
      dedupe_key: dedupeKey || null,
      dibaca: false,
    });
    publishNotification(notifikasi);
    return notifikasi;
  } catch (error) {
    // Dua request bersamaan dapat melewati pengecekan awal; unique index di DB
    // tetap menjadi sumber kebenaran untuk idempotensi.
    if (dedupeKey && error.name === 'SequelizeUniqueConstraintError') {
      return Notifikasi.findOne({ where: { dedupe_key: dedupeKey } });
    }
    console.error('Error membuat notifikasi:', error);
    throw error;
  }
};

/**
 * Notifikasi saat pesanan diterima admin (untuk user)
 */
const notifPesananDiterima = async (pesanan) => {
  try {
    const event = await Event.findByPk(pesanan.event_id);
    return await buatNotifikasi({
      userId: pesanan.user_id,
      jenis: 'pesanan_diterima',
      judul: '✅ Pembayaran Diterima',
      pesan: `Pembayaran Anda untuk ${event?.nama_event || 'event'} telah diterima. Tiket sudah dikirim ke email Anda.`,
      link: `/pembelian/${pesanan.id}`,
      pesananId: pesanan.id,
      dedupeKey: `refund-completed:${pesanan.id}:${pesanan.user_id}`,
      dedupeKey: `payment-approved:${pesanan.id}:${pesanan.user_id}`,
    });
  } catch (error) {
    console.error('Error notif pesanan diterima:', error);
  }
};

/**
 * Notifikasi saat pesanan ditolak admin (untuk user)
 */
const notifPesananDitolak = async (pesanan, alasan) => {
  try {
    const event = await Event.findByPk(pesanan.event_id);
    return await buatNotifikasi({
      userId: pesanan.user_id,
      jenis: 'pesanan_ditolak',
      judul: '❌ Pembayaran Ditolak',
      pesan: `Pembayaran Anda untuk ${event?.nama_event || 'event'} ditolak. Alasan: ${alasan || 'Bukti transfer tidak valid'}`,
      link: `/pembelian/${pesanan.id}`,
      pesananId: pesanan.id,
      dedupeKey: `payment-rejected:${pesanan.id}:${pesanan.user_id}`,
    });
  } catch (error) {
    console.error('Error notif pesanan ditolak:', error);
  }
};

/**
 * Notifikasi saat ada pesanan baru (untuk semua admin)
 */
const notifPesananBaru = async (pesanan, { source = 'order' } = {}) => {
  try {
    // Ambil semua user dengan role admin atau admin_utama
    const admins = await User.findAll({
      where: {
        role: {
          [Op.in]: ['admin', 'admin_utama'],
        },
      },
    });

    const event = await Event.findByPk(pesanan.event_id);
    const user = await User.findByPk(pesanan.user_id);

    // Buat notifikasi untuk setiap admin
    const isProof = source === 'payment-proof';
    const promises = admins.map(admin =>
      buatNotifikasi({
        userId: admin.id,
        jenis: isProof ? 'pembayaran_menunggu_verifikasi' : 'pesanan_baru',
        judul: isProof ? '💳 Bukti Pembayaran Menunggu Verifikasi' : '🧾 Pesanan Baru Masuk',
        pesan: isProof
          ? `${user?.nama || 'Pelanggan'} mengunggah bukti pembayaran untuk pesanan #${pesanan.id}: ${event?.nama_event || 'event'}, ${pesanan.jumlah} tiket, total Rp ${Number(pesanan.total_harga).toLocaleString('id-ID')}.`
          : `${user?.nama || 'Pelanggan'} membuat pesanan #${pesanan.id} untuk ${event?.nama_event || 'event'} (${pesanan.jumlah} tiket, Rp ${Number(pesanan.total_harga).toLocaleString('id-ID')}).`,
        link: '/admin/orders',
        pesananId: pesanan.id,
        dedupeKey: `${source}:${pesanan.id}:${admin.id}`,
      })
    );

    return await Promise.all(promises);
  } catch (error) {
    console.error('Error notif pesanan baru:', error);
  }
};

/**
 * Notifikasi saat pembayaran Midtrans lunas otomatis (untuk user)
 */
const notifPembayaranLunas = async (pesanan) => {
  try {
    const event = await Event.findByPk(pesanan.event_id);
    
    // Notifikasi untuk user
    await buatNotifikasi({
      userId: pesanan.user_id,
      jenis: 'pembayaran_lunas',
      judul: '🎉 Pembayaran Berhasil',
      pesan: `Pembayaran untuk ${event?.nama_event || 'event'} berhasil. Tiket sudah dikirim ke email Anda!`,
      link: `/pembelian/${pesanan.id}`,
      pesananId: pesanan.id,
      dedupeKey: `payment-settled:${pesanan.id}:${pesanan.user_id}`,
    });
    
    // Notifikasi untuk admin juga
    const admins = await User.findAll({
      where: {
        role: {
          [Op.in]: ['admin', 'admin_utama'],
        },
      },
    });
    
    const user = await User.findByPk(pesanan.user_id);
    
    // Buat notifikasi untuk setiap admin
    const promises = admins.map(admin =>
      buatNotifikasi({
        userId: admin.id,
        jenis: 'pembayaran_lunas_admin',
        judul: '💳 Pembayaran Online Lunas',
        pesan: `${user?.nama || 'Pelanggan'} menyelesaikan pembayaran pesanan #${pesanan.id} untuk ${event?.nama_event || 'event'} (${pesanan.jumlah} tiket, Rp ${Number(pesanan.total_harga).toLocaleString('id-ID')}).`,
        link: '/admin/orders',
        pesananId: pesanan.id,
        dedupeKey: `payment-settled-admin:${pesanan.id}:${admin.id}`,
      })
    );
    
    await Promise.all(promises);
  } catch (error) {
    console.error('Error notif pembayaran lunas:', error);
  }
};

/** Notifikasi publik event baru; dipanggil hanya sekali saat status berubah ke aktif. */
const notifEventDipublikasikan = async (event) => {
  const pelanggan = await User.findAll({ where: { role: 'pelanggan', aktif: { [Op.ne]: false } }, attributes: ['id'] });
  return Promise.all(
    pelanggan.map((user) =>
      buatNotifikasi({
        userId: user.id,
        jenis: 'event_baru',
        judul: '🎵 Konser Baru!',
        pesan: `Event ${event.nama_event} sekarang sudah tersedia. Segera cek detail event dan pesan tiketnya.`,
        link: `/events/${event.id}`,
        dedupeKey: `event-published:${event.id}:${user.id}`,
      })
    )
  );
};

/** Notifikasi operasional untuk petugas pembuat transaksi offline. */
const notifTransaksiOffline = async (pesanan, petugasId, berhasil = true) =>
  buatNotifikasi({
    userId: petugasId,
    jenis: berhasil ? 'transaksi_offline_berhasil' : 'transaksi_offline_gagal',
    judul: berhasil ? '✅ Transaksi Loket Tercatat' : '⚠️ Transaksi Loket Gagal',
    pesan: berhasil
      ? `Transaksi #${pesanan.id} untuk ${pesanan.jumlah} tiket berhasil dicatat. Total Rp ${Number(pesanan.total_harga).toLocaleString('id-ID')}.`
      : `Transaksi loket tidak dapat diselesaikan. Periksa data pembeli dan ketersediaan tiket.`,
    link: '/admin/offline/riwayat',
    pesananId: pesanan.id,
    dedupeKey: `offline-transaction:${pesanan.id}:${petugasId}:${berhasil ? 'success' : 'failed'}`,
  });

/**
 * Notifikasi saat refund selesai (untuk user)
 */
const notifRefundSelesai = async (pesanan) => {
  try {
    const event = await Event.findByPk(pesanan.event_id);
    return await buatNotifikasi({
      userId: pesanan.user_id,
      jenis: 'refund_selesai',
      judul: '💰 Refund Selesai',
      pesan: `Refund untuk pesanan ${event?.nama_event || 'event'} telah selesai. Dana dikembalikan ke rekening Anda.`,
      link: `/pembelian/${pesanan.id}`,
      pesananId: pesanan.id,
    });
  } catch (error) {
    console.error('Error notif refund selesai:', error);
  }
};

/**
 * Ambil notifikasi user (dengan pagination)
 */
const getNotifikasiUser = async (userId, { limit = 20, offset = 0, belumDibaca = false }) => {
  try {
    const where = { user_id: userId };
    if (belumDibaca) {
      where.dibaca = false;
    }

    const { count, rows } = await Notifikasi.findAndCountAll({
      where,
      limit,
      offset,
      order: [['created_at', 'DESC']],
      include: [
        {
          model: Pesanan,
          as: 'pesanan',
          attributes: ['id', 'total_harga'],
          include: [
            {
              model: Event,
              as: 'event',
              attributes: ['id', 'nama_event', ['image_url', 'poster']],
            },
          ],
        },
      ],
    });

    return { total: count, notifikasi: rows };
  } catch (error) {
    console.error('Error get notifikasi user:', error);
    throw error;
  }
};

/**
 * Hitung jumlah notifikasi belum dibaca
 */
const countBelumDibaca = async (userId) => {
  try {
    return await Notifikasi.count({
      where: {
        user_id: userId,
        dibaca: false,
      },
    });
  } catch (error) {
    console.error('Error count notifikasi belum dibaca:', error);
    return 0;
  }
};

/**
 * Tandai notifikasi sebagai sudah dibaca
 */
const tandaiDibaca = async (notifikasiId, userId) => {
  try {
    const notifikasi = await Notifikasi.findOne({
      where: {
        id: notifikasiId,
        user_id: userId,
      },
    });

    if (!notifikasi) {
      const error = new Error('Notifikasi tidak ditemukan');
      error.status = 404;
      throw error;
    }

    notifikasi.dibaca = true;
    await notifikasi.save();

    return notifikasi;
  } catch (error) {
    console.error('Error tandai notifikasi dibaca:', error);
    throw error;
  }
};

/**
 * Tandai semua notifikasi user sebagai sudah dibaca
 */
const tandaiSemuaDibaca = async (userId) => {
  try {
    await Notifikasi.update(
      { dibaca: true },
      {
        where: {
          user_id: userId,
          dibaca: false,
        },
      }
    );

    return { success: true };
  } catch (error) {
    console.error('Error tandai semua notifikasi dibaca:', error);
    throw error;
  }
};

/**
 * Hapus notifikasi lama (older than 30 days)
 */
const hapusNotifikasiLama = async () => {
  try {
    const tanggalBatas = new Date();
    tanggalBatas.setDate(tanggalBatas.getDate() - 30);

    const result = await Notifikasi.destroy({
      where: {
        created_at: {
          [Op.lt]: tanggalBatas,
        },
        dibaca: true, // Hanya hapus yang sudah dibaca
      },
    });

    console.log(`🗑️ ${result} notifikasi lama dihapus`);
    return result;
  } catch (error) {
    console.error('Error hapus notifikasi lama:', error);
  }
};

module.exports = {
  buatNotifikasi,
  notifPesananDiterima,
  notifPesananDitolak,
  notifPesananBaru,
  notifPembayaranLunas,
  notifEventDipublikasikan,
  notifTransaksiOffline,
  notifRefundSelesai,
  getNotifikasiUser,
  countBelumDibaca,
  tandaiDibaca,
  tandaiSemuaDibaca,
  hapusNotifikasiLama,
};
