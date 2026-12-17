const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

// Master kategori event (halaman kategori). events.kategori_event menyimpan LABEL kategori ini
// (relasi lama dipertahankan); migrations/20261217_kategori_event_crud.sql menambah FK
// events.kategori_event -> kategori_event.label (ON UPDATE CASCADE, ON DELETE RESTRICT).
const KategoriEvent = sequelize.define('KategoriEvent', {
  id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
  slug: { type: DataTypes.STRING(60), allowNull: false, unique: true },
  label: { type: DataTypes.STRING(30), allowNull: false, unique: true },
  kelompok: { type: DataTypes.STRING(30), allowNull: false },
  ikon: { type: DataTypes.STRING(40), allowNull: false, defaultValue: 'tag' },
  tagline: { type: DataTypes.STRING(160), allowNull: false, defaultValue: '' },
  deskripsi: { type: DataTypes.TEXT, allowNull: false, defaultValue: '' },
  urutan: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
}, {
  tableName: 'kategori_event',
  timestamps: false,
});

module.exports = KategoriEvent;
