// Routes shared by teachers and students: profile, settings, notifications, schedule.
const router = require('express').Router();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const db = require('../config/db');
const { requireLogin } = require('../middleware/auth');
const { studentStats, teacherStats } = require('../services/stats');
const { wrap, clean, toInt, toDate } = require('../utils/helpers');

const AVATAR_DIR = path.join(__dirname, '..', 'uploads', 'avatars');
fs.mkdirSync(AVATAR_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: AVATAR_DIR,
    filename: (req, file, cb) => {
      const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' }[file.mimetype] || '.img';
      cb(null, `u${req.user.id}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)),
});

// ---------- Profile ----------
async function renderProfile(req, res, profileUser) {
  const isSelf = profileUser.id === req.user.id;
  let stats;
  let classes;
  let recentQuizzes = [];
  if (profileUser.role === 'student') {
    stats = await studentStats(profileUser.id);
    classes = await db.query(
      `SELECT c.*, u.name AS teacher_name FROM class_members cm JOIN classes c ON c.id = cm.class_id
       JOIN users u ON u.id = c.teacher_id WHERE cm.student_id = ? ORDER BY c.name`,
      [profileUser.id]
    );
    // A teacher looking at a student only sees attempts from their own classes.
    if (req.user.role === 'teacher' && !isSelf) {
      const mine = new Set((await db.query('SELECT id FROM classes WHERE teacher_id = ?', [req.user.id])).map((c) => c.id));
      stats.attempts = stats.attempts.filter((a) => mine.has(a.class_id));
    }
  } else {
    stats = await teacherStats(profileUser.id);
    classes = await db.query(
      `SELECT c.*, (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = c.id) AS members
       FROM classes c WHERE c.teacher_id = ? ORDER BY c.created_at DESC`,
      [profileUser.id]
    );
    recentQuizzes = await db.query(
      `SELECT q.*, c.name AS class_name FROM quizzes q JOIN classes c ON c.id = q.class_id
       WHERE q.teacher_id = ? AND q.status <> 'draft' ORDER BY q.created_at DESC LIMIT 6`,
      [profileUser.id]
    );
  }
  res.render('shared/profile', { title: isSelf ? 'My profile' : profileUser.name, profileUser, isSelf, stats, classes, recentQuizzes });
}

router.get('/profile', requireLogin, wrap(async (req, res) => {
  const me = await db.one('SELECT * FROM users WHERE id = ?', [req.user.id]);
  await renderProfile(req, res, me);
}));

router.get('/profile/:id', requireLogin, wrap(async (req, res) => {
  const target = await db.one('SELECT * FROM users WHERE id = ?', [toInt(req.params.id)]);
  if (!target) return res.status(404).render('shared/error', { title: 'Not found', code: 404, message: 'User not found.' });
  // Students may view their own profile and teachers' profiles only.
  if (req.user.role === 'student' && target.role === 'student' && target.id !== req.user.id) {
    return res.status(403).render('shared/error', { title: 'Private profile', code: 403, message: "Student profiles are only visible to teachers." });
  }
  await renderProfile(req, res, target);
}));

// ---------- Settings ----------
router.get('/settings', requireLogin, (req, res) => res.render('shared/settings', { title: 'Settings' }));

router.post('/settings/profile', requireLogin, (req, res, next) => {
  upload.single('avatar')(req, res, (err) => {
    if (err) {
      req.flash('error', err.code === 'LIMIT_FILE_SIZE' ? 'Image must be under 2 MB.' : 'Could not upload that image.');
      return res.redirect('/settings');
    }
    next();
  });
}, wrap(async (req, res) => {
  const name = clean(req.body.name, 100);
  if (name.length < 2) {
    req.flash('error', 'Name is too short.');
    return res.redirect('/settings');
  }
  const fields = {
    name,
    bio: clean(req.body.bio, 500) || null,
    phone: clean(req.body.phone, 30) || null,
    institution: clean(req.body.institution, 150) || null,
    department: clean(req.body.department, 100) || null,
  };
  if (req.user.role === 'student') fields.roll_no = clean(req.body.roll_no, 50) || null;

  if (req.file) {
    fields.avatar = req.file.filename;
    if (req.user.avatar) fs.unlink(path.join(AVATAR_DIR, path.basename(req.user.avatar)), () => {});
  } else if (req.body.remove_avatar === '1' && req.user.avatar) {
    fields.avatar = null;
    fs.unlink(path.join(AVATAR_DIR, path.basename(req.user.avatar)), () => {});
  }
  await db.query('UPDATE users SET ? WHERE id = ?', [fields, req.user.id]);
  req.flash('success', 'Profile updated ✨');
  res.redirect('/settings');
}));

router.post('/settings/password', requireLogin, wrap(async (req, res) => {
  const row = await db.one('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  const next = String(req.body.new_password || '');
  if (!(await bcrypt.compare(String(req.body.current_password || ''), row.password_hash))) {
    req.flash('error', 'Current password is incorrect.');
  } else if (next.length < 6) {
    req.flash('error', 'New password must be at least 6 characters.');
  } else if (next !== String(req.body.confirm || '')) {
    req.flash('error', 'New passwords do not match.');
  } else {
    await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(next, 10), req.user.id]);
    req.flash('success', 'Password changed 🔒');
  }
  res.redirect('/settings#password');
}));

// ---------- Notifications ----------
router.get('/notifications', requireLogin, wrap(async (req, res) => {
  const items = await db.query('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 100', [req.user.id]);
  res.render('shared/notifications', { title: 'Notifications', items });
}));

router.get('/api/notifications', requireLogin, wrap(async (req, res) => {
  const items = await db.query('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 15', [req.user.id]);
  const unread = await db.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0', [req.user.id]);
  res.json({ unread: unread.n, items });
}));

router.post('/api/notifications/read-all', requireLogin, wrap(async (req, res) => {
  await db.query('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.user.id]);
  if (req.accepts(['json', 'html']) === 'json') return res.json({ ok: true });
  res.redirect('/notifications');
}));

router.post('/api/notifications/:id/read', requireLogin, wrap(async (req, res) => {
  await db.query('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [toInt(req.params.id), req.user.id]);
  res.json({ ok: true });
}));

router.post('/notifications/clear', requireLogin, wrap(async (req, res) => {
  await db.query('DELETE FROM notifications WHERE user_id = ? AND is_read = 1', [req.user.id]);
  req.flash('success', 'Cleared read notifications.');
  res.redirect('/notifications');
}));

// ---------- Schedule (agenda of quizzes by day) ----------
router.get('/schedule', requireLogin, wrap(async (req, res) => {
  const from = new Date(Date.now() - 7 * 86400000);
  const params = [req.user.id, from, from];
  const sql = req.user.role === 'teacher'
    ? `SELECT q.*, c.name AS class_name, c.color FROM quizzes q JOIN classes c ON c.id = q.class_id
       WHERE q.teacher_id = ? AND q.status <> 'draft' AND (COALESCE(q.start_time, q.end_time, q.created_at) >= ? OR q.end_time >= ?)`
    : `SELECT q.*, c.name AS class_name, c.color FROM quizzes q JOIN classes c ON c.id = q.class_id
       JOIN class_members cm ON cm.class_id = c.id AND cm.student_id = ?
       WHERE q.status <> 'draft' AND (COALESCE(q.start_time, q.end_time, q.created_at) >= ? OR q.end_time >= ?)`;
  const quizzes = await db.query(sql + ' ORDER BY COALESCE(q.start_time, q.end_time, q.created_at) ASC LIMIT 200', params);

  const days = new Map();
  for (const q of quizzes) {
    const d = toDate(q.start_time || q.end_time || q.created_at);
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (!days.has(key)) days.set(key, { date: d, items: [] });
    days.get(key).items.push(q);
  }
  res.render('shared/schedule', { title: 'Schedule', days: [...days.values()] });
}));

module.exports = router;
