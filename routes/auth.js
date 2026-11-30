const router = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../config/db');
const mailer = require('../services/mailer');
const { guestOnly } = require('../middleware/auth');
const { wrap, clean } = require('../utils/helpers');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TEACHER_CODE = String(process.env.TEACHER_CODE || '').trim() || 'TEACH-2026';
// Compare codes ignoring capital letters, spaces, dashes and underscores
// (phone keyboards often auto-capitalise or swap the dash), so "teach 2026" matches "TEACH-2026".
const normCode = (s) => String(s || '').toUpperCase().replace(/[\s\-\u2010-\u2015_]/g, '');

function startSession(req, user) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.userId = user.id;
      req.session.save((e) => (e ? reject(e) : resolve()));
    });
  });
}

router.get('/', (req, res) => res.redirect(req.user ? `/${req.user.role}/dashboard` : '/login'));

// ---------- Login ----------
router.get('/login', guestOnly, (req, res) => {
  res.render('auth/login', { title: 'Log in', form: {}, error: req.query.blocked === '1' ? 'Your account has been blocked. Contact your teacher.' : null });
});

router.post('/login', guestOnly, wrap(async (req, res) => {
  const email = clean(req.body.email, 150).toLowerCase();
  const password = String(req.body.password || '');
  const user = await db.one('SELECT * FROM users WHERE email = ?', [email]);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).render('auth/login', { title: 'Log in', form: { email }, error: 'Incorrect email or password.' });
  }
  if (user.is_blocked) {
    return res.status(403).render('auth/login', { title: 'Log in', form: { email }, error: 'Your account has been blocked. Contact your teacher.' });
  }
  await db.query('UPDATE users SET last_login = ? WHERE id = ?', [new Date(), user.id]);
  await startSession(req, user);
  if (!req.body.remember) req.session.cookie.expires = false; // session cookie only
  req.flash('success', `Welcome back, ${user.name.split(' ')[0]}! 👋`);
  res.redirect(`/${user.role}/dashboard`);
}));

// ---------- Register ----------
router.get('/register', guestOnly, (req, res) => {
  res.render('auth/register', { title: 'Create account', form: { role: 'student' }, error: null });
});

router.post('/register', guestOnly, wrap(async (req, res) => {
  const form = {
    name: clean(req.body.name, 100),
    email: clean(req.body.email, 150).toLowerCase(),
    role: req.body.role === 'teacher' ? 'teacher' : 'student',
    institution: clean(req.body.institution, 150),
    roll_no: clean(req.body.roll_no, 50),
    department: clean(req.body.department, 100),
    teacher_code: clean(req.body.teacher_code, 50),
  };
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirm || '');
  const fail = (error) => res.status(400).render('auth/register', { title: 'Create account', form, error });

  if (form.name.length < 2) return fail('Please enter your full name.');
  if (!EMAIL_RE.test(form.email)) return fail('Please enter a valid email address.');
  if (password.length < 6) return fail('Password must be at least 6 characters.');
  if (password !== confirm) return fail('Passwords do not match.');
  if (form.role === 'teacher' && normCode(req.body.teacher_code) !== normCode(TEACHER_CODE)) {
    console.log(`ℹ️  Teacher sign-up rejected for ${form.email}: wrong teacher code. The correct code is TEACHER_CODE in .env (currently "${TEACHER_CODE}").`);
    return fail('The teacher code is incorrect. Ask your institution for the code.');
  }
  if (await db.one('SELECT id FROM users WHERE email = ?', [form.email])) return fail('An account with this email already exists.');

  const hash = await bcrypt.hash(password, 10);
  const result = await db.query(
    `INSERT INTO users (name, email, password_hash, role, institution, roll_no, department, last_login)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [form.name, form.email, hash, form.role, form.institution || null,
      form.role === 'student' ? form.roll_no || null : null, form.department || null, new Date()]
  );
  await startSession(req, { id: result.insertId });
  req.flash('success', `Account created. Welcome to ${req.app.locals.appName}, ${form.name.split(' ')[0]}! 🎉`);
  res.redirect(`/${form.role}/dashboard`);
}));

// ---------- Logout ----------
router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('quizora.sid');
    res.redirect('/login');
  });
});

// ---------- Forgot / reset password ----------
router.get('/forgot', guestOnly, (req, res) => res.render('auth/forgot', { title: 'Forgot password', error: null, email: '' }));

router.post('/forgot', guestOnly, wrap(async (req, res) => {
  const email = clean(req.body.email, 150).toLowerCase();
  const user = await db.one('SELECT id, name FROM users WHERE email = ?', [email]);
  if (user) {
    const otp = String(crypto.randomInt(100000, 1000000));
    await db.query('UPDATE users SET reset_otp = ?, reset_expires = ? WHERE id = ?', [otp, new Date(Date.now() + 10 * 60000), user.id]);
    if (mailer.enabled) {
      await mailer.send(email, 'Your password reset code', {
        title: `Your reset code: ${otp}`,
        body: `Hi ${user.name}, use this code to reset your password. It expires in 10 minutes. If you didn't ask for this, you can ignore this email.`,
      }).catch((e) => console.warn('[mail]', e.message));
    } else {
      console.log(`\n🔑 Password reset code for ${email}: ${otp} (email is not configured, so it is shown here)\n`);
    }
  }
  // Same response either way, so the form can't be used to discover which emails exist.
  req.flash('info', 'If that email is registered, a 6-digit code has been sent. It expires in 10 minutes.');
  res.redirect(`/reset?email=${encodeURIComponent(email)}`);
}));

router.get('/reset', guestOnly, (req, res) => res.render('auth/reset', { title: 'Reset password', error: null, email: clean(req.query.email || '', 150) }));

router.post('/reset', guestOnly, wrap(async (req, res) => {
  const email = clean(req.body.email, 150).toLowerCase();
  const otp = clean(req.body.otp, 10);
  const password = String(req.body.password || '');
  const fail = (error) => res.status(400).render('auth/reset', { title: 'Reset password', error, email });

  if (password.length < 6) return fail('Password must be at least 6 characters.');
  if (password !== String(req.body.confirm || '')) return fail('Passwords do not match.');
  const user = await db.one('SELECT id, reset_otp, reset_expires FROM users WHERE email = ?', [email]);
  if (!user || !user.reset_otp || user.reset_otp !== otp || new Date(user.reset_expires) < new Date()) {
    return fail('That code is invalid or has expired.');
  }
  await db.query('UPDATE users SET password_hash = ?, reset_otp = NULL, reset_expires = NULL WHERE id = ?', [await bcrypt.hash(password, 10), user.id]);
  req.flash('success', 'Password updated. You can log in now.');
  res.redirect('/login');
}));

module.exports = router;
module.exports.TEACHER_CODE = TEACHER_CODE;
