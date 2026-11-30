// Small shared helpers used by routes and views.

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const toDate = (d) => (d instanceof Date ? d : d ? new Date(d) : null);

// ---------- Dates ----------
function fmtDate(d) {
  d = toDate(d);
  if (!d || isNaN(d)) return '—';
  return d.toLocaleString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
  });
}
function fmtDay(d) {
  d = toDate(d);
  if (!d || isNaN(d)) return '—';
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}
function fmtTime(d) {
  d = toDate(d);
  if (!d || isNaN(d)) return '—';
  return d.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true });
}
// Date -> "YYYY-MM-DDTHH:MM" for <input type="datetime-local">
function toInputDT(d) {
  d = toDate(d);
  if (!d || isNaN(d)) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
// "YYYY-MM-DDTHH:MM" -> Date (server local time) or null
function fromInputDT(s) {
  if (!s || typeof s !== 'string') return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0);
}
function timeAgo(d) {
  d = toDate(d);
  if (!d) return '';
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr ago`;
  const days = Math.round(h / 24);
  if (days < 7) return `${days} day${days > 1 ? 's' : ''} ago`;
  return fmtDay(d);
}
function duration(seconds) {
  if (seconds == null || seconds < 0) return '—';
  seconds = Math.round(seconds);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

// ---------- Numbers ----------
function fmtScore(v) {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}
function pct(score, max) {
  score = Number(score);
  max = Number(max);
  if (!max || isNaN(score)) return 0;
  return Math.round((score / max) * 100);
}
function tone(p) {
  if (p >= 80) return 'good';
  if (p >= 50) return 'mid';
  return 'bad';
}

// ---------- Quiz state ----------
// Works out where a quiz is in its life: draft / upcoming / live / late / ended / closed.
function quizState(q, now = new Date()) {
  if (q.status === 'draft') return { key: 'draft', label: 'Draft', open: false };
  if (q.status === 'closed') return { key: 'closed', label: 'Closed', open: false };
  const start = toDate(q.start_time);
  const end = toDate(q.end_time);
  if (start && now < start) return { key: 'upcoming', label: `Opens ${fmtDate(start)}`, open: false };
  if (end && now > end) {
    if (q.allow_late) return { key: 'late', label: 'Deadline passed — late submissions allowed', open: true };
    return { key: 'ended', label: 'Deadline passed', open: false };
  }
  return { key: 'live', label: end ? `Live · due ${fmtDate(end)}` : 'Live now', open: true };
}

function canSeeResults(q, now = new Date()) {
  if (q.show_results === 'immediately') return true;
  if (q.show_results === 'manual') return !!q.results_published;
  // after_deadline
  if (q.results_published || q.status === 'closed') return true;
  const end = toDate(q.end_time);
  return !end || now > end;
}

const attemptsLabel = (n) => (Number(n) === 0 ? 'Unlimited' : String(n));

// ---------- Misc ----------
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function genCode(len = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}
function initials(name = '') {
  return name.trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || '?';
}
const avatarUrl = (u) => (u && u.avatar ? `/uploads/avatars/${u.avatar}` : null);

// Safe JSON for embedding inside <script type="application/json">
const json = (obj) => JSON.stringify(obj ?? null).replace(/</g, '\\u003c');

const toInt = (v, def = null) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
};
const clean = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const CLASS_COLORS = ['violet', 'blue', 'pink', 'teal', 'amber', 'emerald'];

const QUESTION_TYPES = {
  mcq: 'Multiple choice',
  multi: 'Multiple answers',
  truefalse: 'True / False',
  short: 'Short answer',
};

// Achievement badges, computed from a student's stats.
function badges(s) {
  const list = [
    { key: 'first', icon: 'ri-rocket-2-line', name: 'First Steps', desc: 'Submitted your first quiz', earned: s.submitted >= 1 },
    { key: 'ten', icon: 'ri-fire-line', name: 'On Fire', desc: 'Completed 10 quizzes', earned: s.submitted >= 10 },
    { key: 'perfect', icon: 'ri-star-smile-line', name: 'Perfectionist', desc: 'Scored 100% on a quiz', earned: s.perfect >= 1 },
    { key: 'achiever', icon: 'ri-medal-line', name: 'High Achiever', desc: 'Average of 80%+ over 3+ quizzes', earned: s.submitted >= 3 && s.avg >= 80 },
    { key: 'punctual', icon: 'ri-time-line', name: 'Always On Time', desc: '5+ quizzes, never late', earned: s.submitted >= 5 && s.late === 0 },
    { key: 'social', icon: 'ri-team-line', name: 'Class Member', desc: 'Joined 3 or more classes', earned: s.classes >= 3 },
  ];
  return list;
}

module.exports = {
  wrap, toDate, fmtDate, fmtDay, fmtTime, toInputDT, fromInputDT, timeAgo, duration,
  fmtScore, pct, tone, quizState, canSeeResults, attemptsLabel, shuffle, genCode, initials,
  avatarUrl, json, toInt, clean, CLASS_COLORS, QUESTION_TYPES, badges,
};
