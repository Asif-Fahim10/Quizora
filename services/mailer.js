// Optional email sending. If SMTP is not configured, sending is skipped quietly.
const nodemailer = require('nodemailer');

const enabled = !!(process.env.SMTP_HOST && process.env.SMTP_USER);
let transporter = null;

if (enabled) {
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 465,
    secure: String(process.env.SMTP_SECURE || 'true') === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function template({ title, body, link }) {
  const app = process.env.APP_NAME || 'Quizora';
  const url = (process.env.APP_URL || 'http://localhost:3000') + (link || '');
  return `
  <div style="font-family:Segoe UI,Arial,sans-serif;background:#f4f2ff;padding:32px">
    <div style="max-width:520px;margin:auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 10px 30px rgba(80,60,180,.15)">
      <div style="background:linear-gradient(135deg,#7c3aed,#4f46e5);padding:22px 28px;color:#fff;font-size:20px;font-weight:700">${esc(app)}</div>
      <div style="padding:28px">
        <h2 style="margin:0 0 10px;color:#1e1b4b;font-size:18px">${esc(title)}</h2>
        <p style="color:#4b5563;line-height:1.6;margin:0 0 22px">${esc(body || '')}</p>
        ${link ? `<a href="${esc(url)}" style="display:inline-block;background:#6d28d9;color:#fff;text-decoration:none;padding:11px 20px;border-radius:10px;font-weight:600">Open ${esc(app)}</a>` : ''}
      </div>
    </div>
  </div>`;
}

async function send(to, subject, { title, body, link, html } = {}) {
  if (!enabled) return false;
  await transporter.sendMail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    to,
    subject,
    html: html || template({ title: title || subject, body, link }),
  });
  return true;
}

module.exports = { enabled, send, template };
