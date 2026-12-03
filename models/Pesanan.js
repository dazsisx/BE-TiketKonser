const { DataTypes, Op } = require('sequelize');
const sequelize = require('../config/database');

const Pesanan = sequelize.define('Pesanan', {
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
  },
  user_id: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: {
      model: 'users',
      key: 'id',
    },
  },
  event_id: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: 'events',
      key: 'id',
    },
  },
  kategori_tiket_id: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: 'kategori_tiket',
      key: 'id',
    },
  },
  jumlah: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 1,
    validate: {
      min: { args: [1], msg: 'Jumlah tiket minimal 1' },
      max: { args: [5], msg: 'Maksimal pembelian 5 tiket' },
    },
  },
  total_harga: {
    type: DataTypes.DECIMAL(14, 2),
    allowNull: false,
  },
  status_bayar: {
    type: DataTypes.ENUM('pending', 'lunas', 'ditolak', 'kadaluarsa'),
    defaultValue: 'pending',
  },
  bukti_bayar: {
    type: DataTypes.STRING(255),
    allowNull: true,
  },
  gateway_order_id: {
    type: DataTypes.STRING(100),
    allowNull: true,
    unique: true,
  },
  payment_url: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  payment_status: {
    type: DataTypes.STRING(50),
    allowNull: true,
  },
  kode_tiket: {
    type: DataTypes.STRING(50),
    allowNull: true,
    unique: true,
  },
  qr_code: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  catatan: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  // Kolom berikut sudah ada di tabel pesanan (Supabase); didefinisikan di sini
  // supaya Sequelize ikut menyimpan dan membaca nilainya.
  order_type: {
    type: DataTypes.STRING(20),
    defaultValue: 'online',
    validate: {
      isIn: { args: [['online', 'offline']], msg: 'order_type tidak valid' },
    },
  },
  nama_pembeli: {
    type: DataTypes.STRING(100),
    allowNull: true,
  },
  no_telepon_pembeli: {
    type: DataTypes.STRING(20),
    allowNull: true,
  },
  email_pembeli: {
    type: DataTypes.STRING(150),
    allowNull: true,
  },
  // ----- Admin Offline (lihat migrations/20261201_offline_batal_metode_bayar.sql) -----
  // tunai | midtrans. NULL untuk pesanan online lama.
  metode_bayar: {
    type: DataTypes.STRING(20),
    allowNull: true,
    validate: {
      isIn: { args: [['tunai', 'midtrans']], msg: 'Metode bayar tidak valid' },
    },
  },
  // Pembatalan (void) transaksi. Pesanan batal memakai status_bayar 'ditolak' + dibatalkan_pada terisi.
  dibatalkan_oleh: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'users', key: 'id' },
  },
  dibatalkan_pada: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  alasan_batal: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  // Kunci dari header Idempotency-Key: kirim ulang permintaan yang sama tidak membuat transaksi baru.
  idempotency_key: {
    type: DataTypes.STRING(64),
    allowNull: true,
  },
}, {
  tableName: 'pesanan',
  indexes: [
    {
      name: 'pesanan_idem_key_unique',
      unique: true,
      fields: ['dibuat_oleh', 'idempotency_key'],
      where: { idempotency_key: { [Op.ne]: null } },
    },
  ],
});

module.exports = Pesanan;