const sequelize = require('../config/database');
const User = require('./User');
const Artis = require('./Artis');
const Event = require('./Event');
const KategoriEvent = require('./KategoriEvent');
const EventArtis = require('./EventArtis');
const KategoriTiket = require('./KategoriTiket');
const Pesanan = require('./Pesanan');
const PasswordResetOtp = require('./PasswordResetOtp');
const CekPesananOtp = require('./CekPesananOtp');
const Tiket = require('./Tiket');
const Wishlist = require('./Wishlist');
const EventPetugas = require('./EventPetugas');
const ShiftKasir = require('./ShiftKasir');
const AuditLog = require('./AuditLog');
const Notifikasi = require('./Notifikasi');

// ===== RELASI =====

// Artis -> Event (1 artis punya banyak event) - DEPRECATED, gunakan event_artis untuk many-to-many
Artis.hasMany(Event, { foreignKey: 'artist_id', as: 'events' });
Event.belongsTo(Artis, { foreignKey: 'artist_id', as: 'artis' });

// Event <-> Artis (many-to-many lewat event_artis junction table)
Event.belongsToMany(Artis, { 
  through: EventArtis, 
  foreignKey: 'event_id', 
  otherKey: 'artis_id',
  as: 'artis_lineup' 
});
Artis.belongsToMany(Event, { 
  through: EventArtis, 
  foreignKey: 'artis_id', 
  otherKey: 'event_id',
  as: 'event_lineup' 
});

// Direct associations untuk EventArtis
EventArtis.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
EventArtis.belongsTo(Artis, { foreignKey: 'artis_id', as: 'artis' });

// Event -> KategoriTiket (1 event punya banyak kategori tiket)
Event.hasMany(KategoriTiket, { foreignKey: 'event_id', as: 'kategori_tiket' });
KategoriTiket.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });

// User -> Pesanan (1 user punya banyak pesanan)
User.hasMany(Pesanan, { foreignKey: 'user_id', as: 'pesanan' });
Pesanan.belongsTo(User, { foreignKey: 'dibuat_oleh', as: 'petugas' });
Pesanan.belongsTo(User, { foreignKey: 'user_id', as: 'user' });
// Pelaku aksi admin pada pesanan: penyetuju pembayaran, pembatal (void/refund), dan pengembali dana.
Pesanan.belongsTo(User, { foreignKey: 'diverifikasi_oleh', as: 'verifikator' });
Pesanan.belongsTo(User, { foreignKey: 'dibatalkan_oleh', as: 'pembatal' });
Pesanan.belongsTo(User, { foreignKey: 'refund_oleh', as: 'pengembali' });

// Event -> Pesanan (1 event punya banyak pesanan)
Event.hasMany(Pesanan, { foreignKey: 'event_id', as: 'pesanan' });
Pesanan.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });

// KategoriTiket -> Pesanan (1 kategori punya banyak pesanan)
KategoriTiket.hasMany(Pesanan, { foreignKey: 'kategori_tiket_id', as: 'pesanan' });
Pesanan.belongsTo(KategoriTiket, { foreignKey: 'kategori_tiket_id', as: 'kategori_tiket' });

// Pesanan -> Tiket (1 pesanan punya N tiket, masing-masing dengan QR sendiri)
Pesanan.hasMany(Tiket, { foreignKey: 'pesanan_id', as: 'tiket' });
Tiket.belongsTo(Pesanan, { foreignKey: 'pesanan_id', as: 'pesanan' });
Tiket.belongsTo(User, { foreignKey: 'digunakan_oleh', as: 'petugas_scan' });

// User -> PasswordResetOtp (1 user punya banyak riwayat OTP reset password)
User.hasMany(PasswordResetOtp, { foreignKey: 'user_id', as: 'password_reset_otps' });
PasswordResetOtp.belongsTo(User, { foreignKey: 'user_id', as: 'user' });

// User -> Wishlist -> Event (event yang disimpan pelanggan)
User.hasMany(Wishlist, { foreignKey: 'user_id', as: 'wishlist' });
Wishlist.belongsTo(User, { foreignKey: 'user_id', as: 'user' });
Event.hasMany(Wishlist, { foreignKey: 'event_id', as: 'wishlist' });
Wishlist.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });

// Event <-> User lewat penugasan petugas loket (tabel event_petugas)
Event.hasMany(EventPetugas, { foreignKey: 'event_id', as: 'penugasan', onDelete: 'CASCADE' });
EventPetugas.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
EventPetugas.belongsTo(User, { foreignKey: 'user_id', as: 'petugas' });
EventPetugas.belongsTo(User, { foreignKey: 'dibuat_oleh', as: 'penugas' });
User.hasMany(EventPetugas, { foreignKey: 'user_id', as: 'penugasan' });

// User -> ShiftKasir (shift kasir petugas loket)
User.hasMany(ShiftKasir, { foreignKey: 'user_id', as: 'shift' });
ShiftKasir.belongsTo(User, { foreignKey: 'user_id', as: 'petugas' });

// User -> Notifikasi (1 user punya banyak notifikasi)
User.hasMany(Notifikasi, { foreignKey: 'user_id', as: 'notifikasi' });
Notifikasi.belongsTo(User, { foreignKey: 'user_id', as: 'user' });
Pesanan.hasMany(Notifikasi, { foreignKey: 'pesanan_id', as: 'notifikasi' });
Notifikasi.belongsTo(Pesanan, { foreignKey: 'pesanan_id', as: 'pesanan' });

module.exports = {
  sequelize,
  User,
  Artis,
  Event,
  KategoriEvent,
  EventArtis,
  KategoriTiket,
  Pesanan,
  Tiket,
  PasswordResetOtp,
  CekPesananOtp,
  Wishlist,
  EventPetugas,
  ShiftKasir,
  AuditLog,
  Notifikasi,
};
