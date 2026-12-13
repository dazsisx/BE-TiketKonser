// controllers/notifikasiController.js
const {
  getNotifikasiUser,
  countBelumDibaca,
  tandaiDibaca,
  tandaiSemuaDibaca,
} = require('../services/notifikasiService');
const { subscribeUserNotifications } = require('../services/notificationStream');

/**
 * GET /api/notifikasi
 * Ambil daftar notifikasi user
 */
exports.getNotifikasi = async (req, res) => {
  try {
    const userId = req.user.id;
    const limit = parseInt(req.query.limit) || 20;
    const offset = parseInt(req.query.offset) || 0;
    const belumDibaca = req.query.belum_dibaca === 'true';

    const result = await getNotifikasiUser(userId, { limit, offset, belumDibaca });

    res.json({
      success: true,
      data: result.notifikasi,
      total: result.total,
      limit,
      offset,
    });
  } catch (error) {
    console.error('Error get notifikasi:', error);
    res.status(500).json({
      success: false,
      message: 'Gagal mengambil notifikasi',
      error: error.message,
    });
  }
};

/**
 * GET /api/notifikasi/count
 * Hitung jumlah notifikasi belum dibaca
 */
exports.countBelumDibaca = async (req, res) => {
  try {
    const userId = req.user.id;
    const count = await countBelumDibaca(userId);

    res.json({
      success: true,
      count,
    });
  } catch (error) {
    console.error('Error count notifikasi:', error);
    res.status(500).json({
      success: false,
      message: 'Gagal menghitung notifikasi',
      error: error.message,
    });
  }
};

/**
 * PUT /api/notifikasi/:id/baca
 * Tandai notifikasi sebagai sudah dibaca
 */
exports.tandaiDibaca = async (req, res) => {
  try {
    const notifikasiId = parseInt(req.params.id);
    const userId = req.user.id;

    const notifikasi = await tandaiDibaca(notifikasiId, userId);

    res.json({
      success: true,
      message: 'Notifikasi ditandai sebagai sudah dibaca',
      data: notifikasi,
    });
  } catch (error) {
    console.error('Error tandai notifikasi dibaca:', error);
    const status = error.status || 500;
    res.status(status).json({
      success: false,
      message: error.message || 'Gagal menandai notifikasi',
    });
  }
};

/**
 * PUT /api/notifikasi/baca-semua
 * Tandai semua notifikasi sebagai sudah dibaca
 */
exports.tandaiSemuaDibaca = async (req, res) => {
  try {
    const userId = req.user.id;

    await tandaiSemuaDibaca(userId);

    res.json({
      success: true,
      message: 'Semua notifikasi ditandai sebagai sudah dibaca',
    });
  } catch (error) {
    console.error('Error tandai semua notifikasi dibaca:', error);
    res.status(500).json({
      success: false,
      message: 'Gagal menandai semua notifikasi',
      error: error.message,
    });
  }
};

/**
 * GET /api/notifikasi/stream
 * Server-Sent Events yang terautentikasi. Token diverifikasi oleh `protect`
 * sebelum stream dibuka, sehingga event tidak pernah dipilih berdasarkan userId
 * dari client atau query string.
 */
exports.stream = (req, res) => {
  res.status(200).set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  res.write(`event: ready\ndata: ${JSON.stringify({ user_id: req.user.id })}\n\n`);

  const unsubscribe = subscribeUserNotifications(req.user.id, (notification) => {
    res.write(`event: notification\ndata: ${JSON.stringify(notification)}\n\n`);
  });
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 25000);
  heartbeat.unref?.();
  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
    res.end();
  });
};
