const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

// Catatan aktivitas admin/petugas. Append-only: trigger di database menolak UPDATE dan DELETE
// (lihat migrations/20261205_admin_utama_akun_audit_refund.sql). Tanpa foreign key supaya catatan tetap utuh
// walau akun atau data yang dirujuk dihapus; nama pelaku disalin ke `user_nama` saat kejadian.
const AuditLog = sequelize.define('AuditLog', {
  id: {
    type: DataTypes.BIGINT,
    autoIncrement: true,
    primaryKey: true,
  },
  waktu: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW,
  },
  user_id: { type: DataTypes.INTEGER, allowNull: true },
  user_nama: { type: DataTypes.STRING(100), allowNull: true },
  user_role: { type: DataTypes.STRING(20), allowNull: true },
  aksi: { type: DataTypes.STRING(60), allowNull: false },
  entitas: { type: DataTypes.STRING(40), allowNull: false },
  entitas_id: { type: DataTypes.INTEGER, allowNull: true },
  ringkasan: { type: DataTypes.TEXT, allowNull: false },
  sebelum: { type: DataTypes.JSONB, allowNull: true },
  sesudah: { type: DataTypes.JSONB, allowNull: true },
  ip: { type: DataTypes.STRING(64), allowNull: true },
  user_agent: { type: DataTypes.STRING(255), allowNull: true },
}, {
  tableName: 'audit_log',
  timestamps: false,
  indexes: [
    { name: 'audit_log_waktu_idx', fields: ['waktu', 'id'] },
    { name: 'audit_log_user_idx', fields: ['user_id', 'waktu'] },
    { name: 'audit_log_entitas_idx', fields: ['entitas', 'entitas_id', 'waktu'] },
    { name: 'audit_log_aksi_idx', fields: ['aksi', 'waktu'] },
  ],
});

module.exports = AuditLog;
