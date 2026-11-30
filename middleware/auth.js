const db = require('../config/db');

// Loads the logged-in user fresh from the DB on every request (so blocks/profile edits apply instantly)
// and exposes it, plus flash messages and unread notification count, to every view.
async function loadUser(req, res, next) {
  try {
    res.locals.user = null;
    res.locals.unreadCount = 0;
    res.locals.pendingGrading = 0;
    res.locals.currentPath = req.path;

    req.flash = (type, msg) => {
      req.session.flash = req.session.flash || [];
      req.session.flash.push({ type, msg });
    };
    res.locals.getFlash = () => {
      const f = req.session.flash || [];
      req.session.flash = [];
      return f;
    };

    const uid = req.session.userId;
    if (!uid) return next();

    const user = await db.one(
      'SELECT id, name, email, role, avatar, bio, phone, institution, department, roll_no, is_blocked, created_at, last_login FROM users WHERE id = ?',
      [uid]
    );
    if (!user || user.is_blocked) {
      return req.session.destroy(() => res.redirect('/login?blocked=' + (user ? 1 : 0)));
    }
    req.user = user;
    res.locals.user = user;

    const unread = await db.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0', [uid]);
    res.locals.unreadCount = unread.n;

    if (user.role === 'teacher') {
      const p = await db.one(
        `SELECT COUNT(*) AS n FROM attempts a JOIN quizzes q ON q.id = a.quiz_id
         WHERE q.teacher_id = ? AND a.status = 'submitted' AND a.needs_grading = 1`,
        [uid]
      );
      res.locals.pendingGrading = p.n;
    }
    next();
  } catch (e) {
    next(e);
  }
}

const requireLogin = (req, res, next) => {
  if (!req.user) {
    if (req.path.startsWith('/api/') || req.xhr) return res.status(401).json({ error: 'Not logged in' });
    return res.redirect('/login');
  }
  next();
};

const requireRole = (role) => (req, res, next) => {
  if (!req.user) return res.redirect('/login');
  if (req.user.role !== role) return res.redirect(`/${req.user.role}/dashboard`);
  next();
};

const guestOnly = (req, res, next) => (req.user ? res.redirect(`/${req.user.role}/dashboard`) : next());

module.exports = { loadUser, requireLogin, requireRole, guestOnly };
