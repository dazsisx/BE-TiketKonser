// Pastikan migrasi sudah dijalankan. Sequelize.sync() hanya membuat tabel yang belum ada dan TIDAK menambah kolom
// ke tabel lama, jadi tanpa pengecekan ini kode baru baru ketahuan salah saat query pertama gagal di tengah operasional.
const MIGRASI = '20261211_notification_realtime_publication.sql';

const SKEMA_WAJIB = {
  users: ['aktif', 'token_valid_sejak', 'terakhir_login_pada'],
  pesanan: [
    'diverifikasi_oleh', 'diverifikasi_pada', 'catatan_verifikasi',
    'refund_status', 'refund_jumlah', 'refund_oleh', 'refund_pada', 'refund_ref', 'refund_catatan',
  ],
  audit_log: ['id', 'waktu', 'user_id', 'aksi', 'entitas', 'entitas_id', 'ringkasan', 'sebelum', 'sesudah'],
  events: ['published_notified_at'],
  notifikasi: ['id', 'user_id', 'jenis', 'dedupe_key', 'dibaca', 'created_at'],
};

/** Daftar "tabel.kolom" yang belum ada (tabel yang belum ada ikut dihitung). */
const cariSkemaKurang = async (sequelize) => {
  const [rows] = await sequelize.query(
    `SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name IN (:tabel)`,
    { replacements: { tabel: Object.keys(SKEMA_WAJIB) } }
  );
  const ada = new Set(rows.map((r) => `${r.table_name}.${r.column_name}`));
  const kurang = [];
  for (const [tabel, kolom] of Object.entries(SKEMA_WAJIB)) {
    for (const k of kolom) if (!ada.has(`${tabel}.${k}`)) kurang.push(`${tabel}.${k}`);
  }
  return kurang;
};

const pastikanSkema = async (sequelize) => {
  const kurang = await cariSkemaKurang(sequelize);
  if (kurang.length) {
    throw new Error(
      `Skema database belum diperbarui (kolom belum ada: ${kurang.join(', ')}). ` +
        `Jalankan migrations/${MIGRASI} di Supabase (SQL editor), lalu jalankan ulang server.`
    );
  }
};

module.exports = { MIGRASI, SKEMA_WAJIB, cariSkemaKurang, pastikanSkema };
