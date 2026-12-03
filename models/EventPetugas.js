const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

// Penugasan petugas loket (admin_offline) ke event. Lihat migrations/20261202_event_petugas.sql.
// Event tanpa satu pun baris di sini dianggap terbuka untuk semua admin_offline (utils/penugasan.js).
const EventPetugas = sequelize.define('EventPetugas', {
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
  },
  event_id: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: { model: 'events', key: 'id' },
  },
  user_id: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: { model: 'users', key: 'id' },
  },
  dibuat_oleh: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'users', key: 'id' },
  },
}, {
  tableName: 'event_petugas',
  timestamps: true,
  createdAt: 'dibuat_pada',
  updatedAt: false,
  indexes: [
    { name: 'uq_event_petugas_event_user', unique: true, fields: ['event_id', 'user_id'] },
    { name: 'event_petugas_user_idx', fields: ['user_id'] },
  ],
});

module.exports = EventPetugas;
