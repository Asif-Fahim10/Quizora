// Student area: classes, quizzes, taking quizzes, results, leaderboard.
const router = require('express').Router();
const db = require('../config/db');
const { notify } = require('../services/notify');
const { questionsForAttempt, loadQuestions, finalizeAttempt, attemptDeadline, parseSelected } = require('../services/grading');
const { studentStats } = require('../services/stats');
const H = require('../utils/helpers');

const { wrap, clean, toInt, pct, quizState, canSeeResults, toDate, shuffle } = H;

const notFound = (res, what = 'Page') =>
  res.status(404).render('shared/error', { title: 'Not found', code: 404, message: `${what} not found, or you don't have access to it.` });

// All non-draft quizzes in the student's classes, with their own attempt info.
async function myQuizzes(studentId, extraWhere = '', params = []) {
  const rows = await db.query(
    `SELECT q.*, c.name AS class_name, c.color, u.name AS teacher_name,
       (SELECT COUNT(*) FROM questions qs WHERE qs.quiz_id = q.id) AS question_count,
       (SELECT COALESCE(SUM(qs.points), 0) FROM questions qs WHERE qs.quiz_id = q.id) AS total_points,
       (SELECT COUNT(*) FROM attempts a WHERE a.quiz_id = q.id AND a.student_id = cm.student_id) AS my_attempts,
       (SELECT COUNT(*) FROM attempts a WHERE a.quiz_id = q.id AND a.student_id = cm.student_id AND a.status = 'submitted') AS my_submitted,
       (SELECT a.id FROM attempts a WHERE a.quiz_id = q.id AND a.student_id = cm.student_id AND a.status = 'in_progress' LIMIT 1) AS in_progress_id
     FROM quizzes q
     JOIN classes c ON c.id = q.class_id
     JOIN class_members cm ON cm.class_id = c.id AND cm.student_id = ?
     JOIN users u ON u.id = c.teacher_id
     WHERE q.status <> 'draft' ${extraWhere}
     ORDER BY COALESCE(q.start_time, q.created_at) DESC`,
    [studentId, ...params]
  );
  const now = new Date();
  for (const q of rows) {
    q.state = quizState(q, now);
    q.attemptsLeft = q.max_attempts === 0 ? Infinity : Math.max(0, q.max_attempts - q.my_attempts);
    q.canStart = q.state.open && q.question_count > 0 && (q.attemptsLeft > 0 || q.in_progress_id);
    if (q.in_progress_id) q.group = 'todo';
    else if (q.state.key === 'upcoming') q.group = 'upcoming';
    else if (q.my_submitted > 0 && !q.canStart) q.group = 'done';
    else if (q.my_submitted > 0) q.group = 'done';
    else if (q.canStart) q.group = 'todo';
    else q.group = 'missed';
  }
  return rows;
}

async function accessibleQuiz(studentId, quizId) {
  const rows = await myQuizzes(studentId, 'AND q.id = ?', [toInt(quizId)]);
  return rows[0] || null;
}

// =====================================================================
// Dashboard
// =====================================================================
router.get('/dashboard', wrap(async (req, res) => {
  const [stats, quizzes] = await Promise.all([studentStats(req.user.id), myQuizzes(req.user.id)]);
  const todo = quizzes.filter((q) => q.group === 'todo')
    .sort((a, b) => (toDate(a.end_time)?.getTime() || Infinity) - (toDate(b.end_time)?.getTime() || Infinity));
  const upcoming = quizzes.filter((q) => q.group === 'upcoming').sort((a, b) => toDate(a.start_time) - toDate(b.start_time));
  const next = upcoming[0] || null;
  const announcements = await db.query(
    `SELECT an.*, c.name AS class_name, c.color FROM announcements an
     JOIN class_members cm ON cm.class_id = an.class_id AND cm.student_id = ?
     JOIN classes c ON c.id = an.class_id ORDER BY an.created_at DESC LIMIT 4`,
    [req.user.id]
  );
  res.render('student/dashboard', {
    title: 'Dashboard', stats, todo: todo.slice(0, 6), upcoming: upcoming.slice(0, 5), next, announcements,
    recent: stats.attempts.filter((a) => a.visible).slice(0, 5),
    missed: quizzes.filter((q) => q.group === 'missed').length,
  });
}));

// =====================================================================
// Classes
// =====================================================================
router.get('/classes', wrap(async (req, res) => {
  const classes = await db.query(
    `SELECT c.*, u.name AS teacher_name, u.avatar AS teacher_avatar, u.id AS teacher_id,
       (SELECT COUNT(*) FROM class_members x WHERE x.class_id = c.id) AS members,
       (SELECT COUNT(*) FROM quizzes q WHERE q.class_id = c.id AND q.status <> 'draft') AS quizzes
     FROM class_members cm JOIN classes c ON c.id = cm.class_id JOIN users u ON u.id = c.teacher_id
     WHERE cm.student_id = ? ORDER BY cm.joined_at DESC`,
    [req.user.id]
  );
  res.render('student/classes', { title: 'My classes', classes });
}));

router.post('/classes/join', wrap(async (req, res) => {
  const code = clean(req.body.code, 12).toUpperCase().replace(/\s+/g, '');
  const cls = code && await db.one('SELECT * FROM classes WHERE join_code = ?', [code]);
  if (!cls) {
    req.flash('error', 'No class found with that code. Check it with your teacher.');
    return res.redirect('/student/classes');
  }
  const r = await db.query('INSERT IGNORE INTO class_members (class_id, student_id) VALUES (?, ?)', [cls.id, req.user.id]);
  if (r.affectedRows) {
    await notify(cls.teacher_id, { type: 'class', title: `${req.user.name} joined "${cls.name}"`, link: `/teacher/classes/${cls.id}` });
    req.flash('success', `You joined "${cls.name}" 🎉`);
  } else {
    req.flash('info', `You're already in "${cls.name}".`);
  }
  res.redirect(`/student/classes/${cls.id}`);
}));

router.post('/classes/:id/leave', wrap(async (req, res) => {
  await db.query('DELETE FROM class_members WHERE class_id = ? AND student_id = ?', [toInt(req.params.id), req.user.id]);
  req.flash('success', 'You left the class.');
  res.redirect('/student/classes');
}));

router.get('/classes/:id', wrap(async (req, res) => {
  const cls = await db.one(
    `SELECT c.*, u.name AS teacher_name, u.avatar AS teacher_avatar, u.id AS teacher_id, u.department AS teacher_dept
     FROM classes c JOIN class_members cm ON cm.class_id = c.id AND cm.student_id = ? JOIN users u ON u.id = c.teacher_id
     WHERE c.id = ?`,
    [req.user.id, toInt(req.params.id)]
  );
  if (!cls) return notFound(res, 'Class');
  const quizzes = await myQuizzes(req.user.id, 'AND q.class_id = ?', [cls.id]);
  const announcements = await db.query('SELECT * FROM announcements WHERE class_id = ? ORDER BY created_at DESC LIMIT 20', [cls.id]);
  const board = await classLeaderboard(cls.id);
  res.render('student/class_detail', { title: cls.name, cls, quizzes, announcements, board: board.slice(0, 5), me: board.find((b) => b.id === req.user.id) });
}));

// =====================================================================
// Quizzes
// =====================================================================
router.get('/quizzes', wrap(async (req, res) => {
  const quizzes = await myQuizzes(req.user.id);
  const tab = ['todo', 'upcoming', 'done', 'missed'].includes(req.query.tab) ? req.query.tab : 'todo';
  const counts = { todo: 0, upcoming: 0, done: 0, missed: 0 };
  for (const q of quizzes) counts[q.group]++;
  let list = quizzes.filter((q) => q.group === tab);
  if (tab === 'todo') list.sort((a, b) => (toDate(a.end_time)?.getTime() || Infinity) - (toDate(b.end_time)?.getTime() || Infinity));
  if (tab === 'upcoming') list.sort((a, b) => toDate(a.start_time) - toDate(b.start_time));
  res.render('student/quizzes', { title: 'Quizzes', quizzes: list, tab, counts });
}));

router.get('/quizzes/:id', wrap(async (req, res) => {
  const quiz = await accessibleQuiz(req.user.id, req.params.id);
  if (!quiz) return notFound(res, 'Quiz');
  const attempts = await db.query('SELECT * FROM attempts WHERE quiz_id = ? AND student_id = ? ORDER BY attempt_number DESC', [quiz.id, req.user.id]);
  const visible = canSeeResults(quiz);
  for (const a of attempts) a.pct = pct(a.score, a.max_score);
  res.render('student/quiz_intro', { title: quiz.title, quiz, attempts, visible });
}));

router.post('/quizzes/:id/start', wrap(async (req, res) => {
  const quiz = await accessibleQuiz(req.user.id, req.params.id);
  if (!quiz) return notFound(res, 'Quiz');

  if (quiz.in_progress_id) {
    const cur = await db.one('SELECT * FROM attempts WHERE id = ?', [quiz.in_progress_id]);
    if (cur.deadline_at && toDate(cur.deadline_at) <= new Date()) {
      await finalizeAttempt(cur.id, { auto: true });
      req.flash('info', 'Your previous attempt ran out of time and was submitted automatically.');
      return res.redirect(`/student/attempts/${cur.id}`);
    }
    return res.redirect(`/student/attempts/${cur.id}/take`);
  }
  if (!quiz.state.open) {
    req.flash('error', `This quiz isn't open right now (${quiz.state.label}).`);
    return res.redirect(`/student/quizzes/${quiz.id}`);
  }
  if (!quiz.question_count) {
    req.flash('error', 'This quiz has no questions yet.');
    return res.redirect(`/student/quizzes/${quiz.id}`);
  }
  if (quiz.attemptsLeft <= 0) {
    req.flash('error', "You've used all your attempts for this quiz.");
    return res.redirect(`/student/quizzes/${quiz.id}`);
  }

  const questions = await loadQuestions(quiz.id);
  const qOrder = (quiz.shuffle_questions ? shuffle(questions) : questions).map((q) => q.id);
  const oOrder = {};
  if (quiz.shuffle_options) {
    for (const q of questions) if (q.type === 'mcq' || q.type === 'multi') oOrder[q.id] = shuffle(q.options).map((o) => o.id);
  }
  const startedAt = new Date();
  const r = await db.query(
    `INSERT INTO attempts (quiz_id, student_id, attempt_number, question_order, option_order, started_at, deadline_at, max_score)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [quiz.id, req.user.id, quiz.my_attempts + 1, JSON.stringify(qOrder), JSON.stringify(oOrder), startedAt,
      attemptDeadline(quiz, startedAt), questions.reduce((s, q) => s + q.points, 0)]
  );
  res.redirect(`/student/attempts/${r.insertId}/take`);
}));

// ---------- Attempt helpers ----------
const ownAttempt = (req, id) => db.one(
  `SELECT a.*, q.title, q.class_id, q.description, q.allow_late, q.negative_marking, q.pass_percent, q.show_results,
          q.results_published, q.end_time, q.start_time, q.status AS quiz_status, q.time_limit_minutes, c.name AS class_name
   FROM attempts a JOIN quizzes q ON q.id = a.quiz_id JOIN classes c ON c.id = q.class_id
   WHERE a.id = ? AND a.student_id = ?`,
  [toInt(id), req.user.id]
);

const GRACE_MS = 30 * 1000; // network slack after the timer hits zero
const expired = (a, grace = 0) => a.deadline_at && toDate(a.deadline_at).getTime() + grace <= Date.now();

async function saveAnswer(attempt, question, { selected, text, flagged }) {
  let sel = null;
  if (question.type !== 'short') {
    const valid = new Set(question.options.map((o) => o.id));
    const ids = [].concat(selected ?? []).map(Number).filter((id) => valid.has(id));
    sel = (question.type === 'multi' ? [...new Set(ids)] : ids.slice(0, 1)).join(',') || null;
  }
  const answerText = question.type === 'short' ? clean(String(text ?? ''), 5000) || null : null;
  await db.query(
    `INSERT INTO answers (attempt_id, question_id, selected_options, answer_text, flagged) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE selected_options = VALUES(selected_options), answer_text = VALUES(answer_text),
       flagged = IF(? IS NULL, flagged, VALUES(flagged))`,
    [attempt.id, question.id, sel, answerText, flagged ? 1 : 0, flagged === undefined ? null : 1]
  );
}

// ---------- Take ----------
router.get('/attempts/:id/take', wrap(async (req, res) => {
  const attempt = await ownAttempt(req, req.params.id);
  if (!attempt) return notFound(res, 'Attempt');
  if (attempt.status === 'submitted') return res.redirect(`/student/attempts/${attempt.id}`);
  if (expired(attempt)) {
    await finalizeAttempt(attempt.id, { auto: true });
    req.flash('info', "Time's up! Your answers were submitted automatically.");
    return res.redirect(`/student/attempts/${attempt.id}`);
  }
  const questions = await questionsForAttempt(attempt);
  const answers = await db.query('SELECT question_id, selected_options, answer_text, flagged FROM answers WHERE attempt_id = ?', [attempt.id]);
  const saved = {};
  for (const a of answers) saved[a.question_id] = { selected: parseSelected(a.selected_options), text: a.answer_text || '', flagged: !!a.flagged };
  // Never send correct answers to the browser while the quiz is running.
  const safe = questions.map((q) => ({
    id: q.id, type: q.type, text: q.question_text, points: q.points,
    options: q.options.map((o) => ({ id: o.id, text: o.option_text })),
  }));
  res.render('student/take_quiz', { title: attempt.title, attempt, questions: safe, saved, serverNow: Date.now() });
}));

router.post('/api/attempts/:id/answer', wrap(async (req, res) => {
  const attempt = await ownAttempt(req, req.params.id);
  if (!attempt) return res.status(404).json({ error: 'Not found' });
  if (attempt.status !== 'in_progress') return res.json({ submitted: true, redirect: `/student/attempts/${attempt.id}` });
  if (expired(attempt, GRACE_MS)) {
    await finalizeAttempt(attempt.id, { auto: true });
    return res.json({ submitted: true, redirect: `/student/attempts/${attempt.id}` });
  }
  const questions = await questionsForAttempt(attempt);
  const q = questions.find((x) => x.id === toInt(req.body.question_id));
  if (!q) return res.status(400).json({ error: 'Unknown question' });
  await saveAnswer(attempt, q, { selected: req.body.selected, text: req.body.text, flagged: req.body.flagged === undefined ? undefined : !!req.body.flagged });
  res.json({ ok: true, savedAt: Date.now() });
}));

router.post('/api/attempts/:id/tab-switch', wrap(async (req, res) => {
  const r = await db.query("UPDATE attempts SET tab_switches = tab_switches + 1 WHERE id = ? AND student_id = ? AND status = 'in_progress'", [toInt(req.params.id), req.user.id]);
  const a = await db.one('SELECT tab_switches FROM attempts WHERE id = ? AND student_id = ?', [toInt(req.params.id), req.user.id]);
  res.json({ ok: !!r.affectedRows, count: a?.tab_switches || 0 });
}));

router.post('/attempts/:id/submit', wrap(async (req, res) => {
  const attempt = await ownAttempt(req, req.params.id);
  if (!attempt) return notFound(res, 'Attempt');
  if (attempt.status === 'in_progress') {
    // Save whatever the form carried (a fallback in case some autosaves failed).
    if (!expired(attempt, GRACE_MS)) {
      const questions = await questionsForAttempt(attempt);
      const ans = req.body.ans || {};
      for (const q of questions) {
        const v = ans[`q${q.id}`];
        if (v === undefined) continue;
        await saveAnswer(attempt, q, q.type === 'short' ? { text: v } : { selected: v });
      }
    }
    const r = await finalizeAttempt(attempt.id, { auto: req.body.auto === '1' });
    if (r) req.flash('success', req.body.auto === '1' ? "⏰ Time's up — your quiz was submitted." : 'Quiz submitted! 🎉');
  }
  res.redirect(`/student/attempts/${attempt.id}`);
}));

// ---------- Review ----------
router.get('/attempts/:id', wrap(async (req, res) => {
  const attempt = await ownAttempt(req, req.params.id);
  if (!attempt) return notFound(res, 'Attempt');
  if (attempt.status === 'in_progress') return res.redirect(`/student/attempts/${attempt.id}/take`);
  const visible = canSeeResults({ ...attempt, status: attempt.quiz_status });
  const questions = await questionsForAttempt(attempt);
  const answers = await db.query('SELECT * FROM answers WHERE attempt_id = ?', [attempt.id]);
  const byQ = new Map(answers.map((a) => [a.question_id, a]));
  res.render('student/attempt', { title: `Review · ${attempt.title}`, attempt, questions, byQ, visible, p: pct(attempt.score, attempt.max_score) });
}));

// =====================================================================
// Results & leaderboard
// =====================================================================
router.get('/results', wrap(async (req, res) => {
  const stats = await studentStats(req.user.id);
  res.render('student/results', { title: 'My results', stats });
}));

async function classLeaderboard(classId) {
  const members = await db.query(
    'SELECT u.id, u.name, u.avatar, u.roll_no FROM class_members cm JOIN users u ON u.id = cm.student_id WHERE cm.class_id = ?',
    [classId]
  );
  const rows = await db.query(
    `SELECT a.student_id, a.quiz_id, a.score, a.max_score, q.show_results, q.results_published, q.end_time, q.status
     FROM attempts a JOIN quizzes q ON q.id = a.quiz_id
     WHERE q.class_id = ? AND a.status = 'submitted' AND a.needs_grading = 0`,
    [classId]
  );
  const now = new Date();
  const best = new Map(); // `${student}:${quiz}` -> {pct, score}
  for (const r of rows) {
    if (!canSeeResults(r, now)) continue;
    const key = `${r.student_id}:${r.quiz_id}`;
    const p = pct(r.score, r.max_score);
    if (!best.has(key) || best.get(key).pct < p) best.set(key, { pct: p, score: Number(r.score) });
  }
  const agg = new Map(members.map((m) => [m.id, { ...m, quizzes: 0, sum: 0, points: 0 }]));
  for (const [key, v] of best) {
    const s = agg.get(Number(key.split(':')[0]));
    if (!s) continue;
    s.quizzes++;
    s.sum += v.pct;
    s.points += v.score;
  }
  const list = [...agg.values()].map((s) => ({ ...s, avg: s.quizzes ? Math.round(s.sum / s.quizzes) : 0 }));
  list.sort((a, b) => b.avg - a.avg || b.quizzes - a.quizzes || b.points - a.points || a.name.localeCompare(b.name));
  let rank = 0;
  let prev = null;
  list.forEach((s, i) => {
    const sig = `${s.avg}|${s.quizzes}|${s.points}`;
    if (sig !== prev) rank = i + 1;
    prev = sig;
    s.rank = s.quizzes ? rank : null;
  });
  return list;
}

router.get('/leaderboard', wrap(async (req, res) => {
  const classes = await db.query(
    'SELECT c.id, c.name, c.color FROM class_members cm JOIN classes c ON c.id = cm.class_id WHERE cm.student_id = ? ORDER BY c.name',
    [req.user.id]
  );
  const selected = classes.find((c) => c.id === toInt(req.query.class)) || classes[0] || null;
  const board = selected ? await classLeaderboard(selected.id) : [];
  res.render('student/leaderboard', { title: 'Leaderboard', classes, selected, board, me: board.find((b) => b.id === req.user.id) });
}));

module.exports = router;
