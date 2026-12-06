require('dotenv').config();
const { sequelize, User, AuditLog } = require('../models');

// Membuat akun ADMIN UTAMA. Sengaja hanya bisa dari server (bukan dari aplikasi) supaya tidak ada jalur
// membuat admin lewat HTTP. Petugas loket dibuat dari menu "Akun & Petugas" di panel admin.
(async () => {
  const [nama, email, password] = process.argv.slice(2);

  if (!nama || !email || !password) {
    console.error('Pemakaian: node scripts/createAdmin.js "Nama" email@contoh.com password');
    process.exit(1);
  }
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    console.error('Password minimal 8 karakter dan harus memuat huruf dan angka.');
    process.exit(1);
  }

  try {
    await sequelize.authenticate();

    const ada = await User.findOne({ where: { email: email.toLowerCase() } });
    if (ada) {
      console.error(`Email ${email} sudah terdaftar (role: ${ada.role}). Tidak ada perubahan.`);
      process.exitCode = 1;
      return;
    }

    const user = await User.create({ nama, email: email.toLowerCase(), password, role: 'admin' });
    await AuditLog.create({
      user_id: null,
      user_nama: 'Skrip server',
      aksi: 'akun.buat_admin',
      entitas: 'akun',
      entitas_id: user.id,
      ringkasan: `Akun admin ${user.email} dibuat lewat scripts/createAdmin.js`,
    }).catch((e) => console.warn('Catatan audit tidak tertulis:', e.message));
    console.log(`Admin dibuat: id=${user.id}, email=${user.email}`);
  } catch (error) {
    console.error('Gagal membuat akun:', error.message);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
})();
