const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const bcrypt = require('bcryptjs');

const User = sequelize.define('User', {
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
  },
  nama: {
    type: DataTypes.STRING(100),
    allowNull: false,
    validate: {
      notEmpty: { msg: 'Nama tidak boleh kosong' },
      len: { args: [2, 100], msg: 'Nama minimal 2 karakter' },
    },
  },
  email: {
    type: DataTypes.STRING(150),
    allowNull: false,
    unique: { msg: 'Email sudah terdaftar' },
    validate: {
      isEmail: { msg: 'Format email tidak valid' },
      notEmpty: { msg: 'Email tidak boleh kosong' },
    },
  },
  password: {
    type: DataTypes.STRING(255),
    allowNull: false,
    validate: {
      notEmpty: { msg: 'Password tidak boleh kosong' },
      len: { args: [6, 255], msg: 'Password minimal 6 karakter' },
    },
  },
  no_telepon: {
    type: DataTypes.STRING(20),
    allowNull: true,
  },
  avatar_url: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  role: {
    type: DataTypes.STRING(20),
    defaultValue: 'pelanggan',
    validate: {
      isIn: { args: [['admin', 'admin_offline', 'petugas_gate', 'pelanggan']], msg: 'Role tidak valid' },
    },
  },
  // Akun nonaktif tidak bisa login dan token lamanya ditolak (lihat migrations/20261205_admin_utama_akun_audit_refund.sql).
  aktif: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },
  // Token yang diterbitkan SEBELUM waktu ini ditolak. Diisi saat admin menonaktifkan akun atau mereset password.
  token_valid_sejak: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  terakhir_login_pada: {
    type: DataTypes.DATE,
    allowNull: true,
  },
}, {
  tableName: 'users',
  hooks: {
    beforeCreate: async (user) => {
      if (user.password) {
        user.password = await bcrypt.hash(user.password, 10);
      }
    },
    beforeUpdate: async (user) => {
      if (user.changed('password')) {
        user.password = await bcrypt.hash(user.password, 10);
      }
    },
  },
});

// Method untuk cek password
User.prototype.cekPassword = async function (password) {
  return await bcrypt.compare(password, this.password);
};

module.exports = User;
