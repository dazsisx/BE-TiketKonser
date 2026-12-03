// services/emailService.js
const { Resend } = require("resend");

const FROM_EMAIL = process.env.RESEND_FROM_EMAIL || "DRStar <no-reply@drstar.id>";
let resend;

function getResendClient() {
  if (!process.env.RESEND_API_KEY) {
    throw new Error(
      "RESEND_API_KEY belum dikonfigurasi. Tambahkan API key Resend ke file .env backend."
    );
  }

  resend ??= new Resend(process.env.RESEND_API_KEY);
  return resend;
}

function buildOtpEmailHtml(
  otp,
  expiryMinutes,
  {
    judul = "Verifikasi Ubah Kata Sandi",
    intro = "Halo, kami menerima permintaan untuk mengatur ulang kata sandi akun DRStar kamu. Gunakan kode verifikasi di bawah ini:",
    abaikan = "Jika kamu tidak meminta perubahan kata sandi, abaikan saja email ini.",
  } = {}
) {
  return `
  <div style="font-family: Arial, Helvetica, sans-serif; background:#FFFBF5; padding: 32px 0;">
    <div style="max-width: 480px; margin: 0 auto; background:#ffffff; border:1px solid #E5E7EB; border-radius:16px; overflow:hidden;">
      <div style="padding: 24px 32px; border-bottom:1px solid #E5E7EB;">
        <span style="font-size:18px; font-weight:700; color:#1F2937;">DR<span style="color:#0F766E;">Star</span></span>
      </div>
      <div style="padding: 32px;">
        <h2 style="margin:0 0 12px; font-size:18px; color:#1F2937;">${judul}</h2>
        <p style="margin:0 0 16px; font-size:14px; line-height:1.6; color:#6B7280;">
          ${intro}
        </p>
        <div style="margin: 24px 0; text-align:center;">
          <span style="display:inline-block; font-size:32px; font-weight:700; letter-spacing:8px; color:#0F766E; background:#0F766E14; padding:14px 24px; border-radius:12px;">
            ${otp}
          </span>
        </div>
        <p style="margin:0 0 8px; font-size:13px; color:#6B7280;">
          Kode ini akan kedaluwarsa dalam <strong>${expiryMinutes} menit</strong>.
        </p>
        <p style="margin:0; font-size:13px; color:#6B7280;">
          Demi keamanan akunmu, jangan bagikan kode ini kepada siapa pun, termasuk pihak yang mengaku dari DRStar.
        </p>
        <p style="margin:24px 0 0; font-size:13px; color:#9CA3AF;">
          ${abaikan}
        </p>
      </div>
      <div style="padding: 16px 32px; border-top:1px solid #E5E7EB; font-size:12px; color:#9CA3AF;">
        &copy; ${new Date().getFullYear()} DRStar. Seluruh hak cipta dilindungi.
      </div>
    </div>
  </div>`;
}

// OTP lupa kata sandi (tidak berubah)
async function sendOtpEmail({ to, otp, expiryMinutes }) {
  const { error } = await getResendClient().emails.send({
    from: FROM_EMAIL,
    to,
    subject: "Kode Verifikasi Ubah Kata Sandi - DRStar",
    html: buildOtpEmailHtml(otp, expiryMinutes),
  });

  if (error) {
    throw new Error("Gagal mengirim email OTP: " + error.message);
  }
}

// OTP untuk cek pesanan tanpa login
async function sendCekPesananOtpEmail({ to, otp, expiryMinutes }) {
  const { error } = await getResendClient().emails.send({
    from: FROM_EMAIL,
    to,
    subject: "Kode Verifikasi Cek Pesanan - DRStar",
    html: buildOtpEmailHtml(otp, expiryMinutes, {
      judul: "Verifikasi Cek Pesanan",
      intro: "Halo, seseorang meminta untuk melihat pesanan tiket yang terhubung dengan email atau nomor HP kamu. Gunakan kode verifikasi di bawah ini:",
      abaikan: "Jika kamu tidak merasa meminta ini, abaikan saja email ini. Pesananmu tetap aman.",
    }),
  });

  if (error) {
    throw new Error("Gagal mengirim email OTP: " + error.message);
  }
}

const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// E-tiket untuk pembelian di loket (offline). Satu QR per tiket, disematkan sebagai gambar inline (cid)
// karena Gmail memblokir gambar data: URI. `tiket` = hasil daftarTiket(); hanya tiket aktif yang punya QR.
async function sendEtiketEmail({ to, namaPembeli, event, kategori, pesanan, tiket }) {
  const aktif = (tiket || []).filter((t) => t.qr_code);
  if (aktif.length === 0) throw new Error("Tidak ada tiket aktif untuk dikirim.");

  const tanggal = event?.tanggal
    ? new Date(event.tanggal).toLocaleDateString("id-ID", {
        timeZone: "Asia/Jakarta",
        day: "2-digit",
        month: "long",
        year: "numeric",
      })
    : "";
  const total = Number(pesanan.total_harga).toLocaleString("id-ID");

  const attachments = aktif.map((t) => ({
    filename: `tiket-${t.nomor_urut}.png`,
    content: String(t.qr_code).replace(/^data:image\/png;base64,/, ""),
    contentId: `qr${t.nomor_urut}`,
    contentType: "image/png",
  }));

  const blokTiket = aktif
    .map(
      (t) => `
        <div style="text-align:center; margin: 20px 0; padding: 16px; border:1px solid #E5E7EB; border-radius:12px;">
          <p style="margin:0 0 8px; font-size:13px; color:#6B7280;">Tiket ${t.nomor_urut} dari ${pesanan.jumlah}</p>
          <img src="cid:qr${t.nomor_urut}" alt="QR tiket ${t.nomor_urut}" width="200" height="200" style="display:inline-block;" />
          <p style="margin:8px 0 0; font-family:monospace; font-size:15px; font-weight:700; letter-spacing:1px; color:#1F2937;">${escapeHtml(t.kode)}</p>
        </div>`
    )
    .join("");

  const html = `
  <div style="font-family: Arial, Helvetica, sans-serif; background:#FFFBF5; padding: 32px 0;">
    <div style="max-width: 520px; margin: 0 auto; background:#ffffff; border:1px solid #E5E7EB; border-radius:16px; overflow:hidden;">
      <div style="padding: 24px 32px; border-bottom:1px solid #E5E7EB;">
        <span style="font-size:18px; font-weight:700; color:#1F2937;">DR<span style="color:#0F766E;">Star</span></span>
      </div>
      <div style="padding: 32px;">
        <h2 style="margin:0 0 4px; font-size:18px; color:#1F2937;">E-tiket kamu</h2>
        <p style="margin:0 0 16px; font-size:14px; color:#6B7280;">Halo ${escapeHtml(namaPembeli)}, terima kasih sudah membeli tiket.</p>
        <p style="margin:0; font-size:15px; font-weight:700; color:#1F2937;">${escapeHtml(event?.nama_event)}</p>
        <p style="margin:4px 0 0; font-size:13px; color:#6B7280;">${escapeHtml(event?.lokasi)}${tanggal ? ` · ${escapeHtml(tanggal)}` : ""}</p>
        <p style="margin:12px 0 0; font-size:13px; color:#6B7280;">${escapeHtml(kategori?.nama_kelas)} · ${pesanan.jumlah} tiket · Rp${total}</p>
        ${blokTiket}
        <p style="margin:0; font-size:13px; line-height:1.6; color:#6B7280;">Tunjukkan QR di atas kepada petugas di pintu masuk. Setiap QR hanya bisa dipakai satu kali.</p>
      </div>
      <div style="padding: 16px 32px; border-top:1px solid #E5E7EB; font-size:12px; color:#9CA3AF;">
        &copy; ${new Date().getFullYear()} DRStar. Seluruh hak cipta dilindungi.
      </div>
    </div>
  </div>`;

  const { error } = await getResendClient().emails.send({
    from: FROM_EMAIL,
    to,
    subject: `E-tiket ${event?.nama_event ?? "DRStar"} - DRStar`,
    html,
    attachments,
  });

  if (error) {
    throw new Error("Gagal mengirim e-tiket: " + error.message);
  }
}

module.exports = { sendOtpEmail, sendCekPesananOtpEmail, sendEtiketEmail };