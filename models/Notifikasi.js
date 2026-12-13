const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const Notifikasi = sequelize.define(
  'Notifikasi',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    user_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'users',
        key: 'id',
      },
      onDelete: 'CASCADE',
    },
    jenis: {
      type: DataTypes.STRING(50),
      allowNull: false,
      comment: 'pesanan_diterima, pesanan_ditolak, pesanan_baru, pembayaran_lunas, refund_selesai',
    },
    judul: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    pesan: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    link: {
      type: DataTypes.STRING(500),
      allowNull: true,
      comment: 'URL untuk redirect saat notif diklik',
    },
    pesanan_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'pesanan',
        key: 'id',
      },
      onDelete: 'CASCADE',
    },
    dedupe_key: {
      type: DataTypes.STRING(180),
      allowNull: true,
      unique: true,
      comment: 'Kunci idempoten agar satu aktivitas tidak membuat notifikasi ganda',
    },
    dibaca: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
  },
  {
    tableName: 'notifikasi',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
  }
);

module.exports = Notifikasi;
