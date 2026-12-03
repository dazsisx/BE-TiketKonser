const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

// Shift kasir petugas loket. Lihat migrations/20261202_shift_kasir.sql untuk definisi angka.
// DECIMAL dari Postgres dikirim sebagai string; controller mengubahnya ke Number.
const ShiftKasir = sequelize.define('ShiftKasir', {
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
  },
  user_id: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: { model: 'users', key: 'id' },
  },
  dibuka_pada: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW,
  },
  ditutup_pada: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  kas_awal: {
    type: DataTypes.DECIMAL(14, 2),
    allowNull: false,
    defaultValue: 0,
  },
  kas_tunai_sistem: {
    type: DataTypes.DECIMAL(14, 2),
    allowNull: true,
  },
  kas_tunai_hitung: {
    type: DataTypes.DECIMAL(14, 2),
    allowNull: true,
  },
  selisih: {
    type: DataTypes.DECIMAL(14, 2),
    allowNull: true,
  },
  catatan: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  // TRUE = petugas tidak menghitung uang fisik; hitung diisi = sistem dan selisih 0 oleh sistem.
  hitung_otomatis: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  },
}, {
  tableName: 'shift_kasir',
  timestamps: false,
  indexes: [
    {
      name: 'uq_shift_kasir_satu_terbuka',
      unique: true,
      fields: ['user_id'],
      where: { ditutup_pada: null },
    },
    { name: 'shift_kasir_user_dibuka_idx', fields: ['user_id', 'dibuka_pada'] },
  ],
});

module.exports = ShiftKasir;
