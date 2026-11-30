// Teacher (admin) area: classes, quizzes, questions, results, grading, user management.
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../config/db');
const { notify, classMemberIds, submittedStudentIds } = require('../services/notify');
const { loadQuestions, questionsForAttempt, autoGrade, recalcAttempt } = require('../services/grading');
const { teacherStats } = require('../services/stats');
const H = require('../utils/helpers');

const { wrap, clean, toInt, pct, quizState, canSeeResults, fmtScore, fmtDate, toDate } = H;

const notFound = (res, what = 'Page') =>
  res.status(404).render('shared/error', { title: 'Not found', code: 404, message: `${what} not found, or it isn't yours.` });

const ownClass = (req, id) => db.one('SELECT * FROM classes WHERE id = ? AND teacher_id = ?', [toInt(id), req.user.id]);
const ownQuiz = (req, id) => db.one(
  `SELECT q.*, c.name AS class_name, c.color FROM quizzes q JOIN classes c ON c.id = q.class_id
   WHERE q.id = ? AND q.teacher_id = ?`,
  [toInt(id), req.user.id]
);
const ownQuestion = (req, id) => db.one(
  `SELECT qs.*, q.teacher_id FROM questions qs JOIN quizzes q ON q.id = qs.quiz_id WHERE qs.id = ? AND q.teacher_id = ?`,
  [toInt(id), req.user.id]
);

async function uniqueJoinCode() {
  for (;;) {
    const code = H.genCode(6);
    if (!(await db.one('SELECT id FROM classes WHERE join_code = ?', [code]))) return code;
  }
}

// =====================================================================
// Dashboard
// =====================================================================
router.get('/dashboard', wrap(async (req, res) => {
  const stats = await teacherStats(req.user.id);
  const now = new Date();

  const active = await db.query(
    `SELECT q.*, c.name AS class_name, c.color,
       (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = q.class_id) AS members,
       (SELECT COUNT(DISTINCT a.student_id) FROM attempts a WHERE a.quiz_id = q.id AND a.status = 'submitted') AS submitted
     FROM quizzes q JOIN classes c ON c.id = q.class_id
     WHERE q.teacher_id = ? AND q.status = 'published'
     ORDER BY COALESCE(q.start_time, q.created_at) DESC LIMIT 30`,
    [req.user.id]
  );
  const live = active.filter((q) => ['live', 'late'].includes(quizState(q, now).key)).slice(0, 6);
  const upcoming = active.filter((q) => quizState(q, now).key === 'upcoming')
    .sort((a, b) => toDate(a.start_time) - toDate(b.start_time)).slice(0, 5);

  const recent = await db.query(
    `SELECT a.*, u.name AS student_name, u.avatar, q.title FROM attempts a
     JOIN quizzes q ON q.id = a.quiz_id JOIN users u ON u.id = a.student_id
     WHERE q.teacher_id = ? AND a.status = 'submitted' ORDER BY a.submitted_at DESC LIMIT 8`,
    [req.user.id]
  );
  const platform = await db.one(
    `SELECT SUM(role = 'student') AS students, SUM(role = 'teacher') AS teachers, SUM(is_blocked) AS blocked,
            SUM(created_at >= ?) AS new_week FROM users`,
    [new Date(Date.now() - 7 * 86400000)]
  );
  const todaySubs = await db.one(
    `SELECT COUNT(*) AS n FROM attempts a JOIN quizzes q ON q.id = a.quiz_id
     WHERE q.teacher_id = ? AND a.status = 'submitted' AND a.submitted_at >= ?`,
    [req.user.id, new Date(now.getFullYear(), now.getMonth(), now.getDate())]
  );
  res.render('teacher/dashboard', { title: 'Dashboard', stats, live, upcoming, recent, platform, todaySubs: todaySubs.n });
}));

// =====================================================================
// Classes
// =====================================================================
router.get('/classes', wrap(async (req, res) => {
  const classes = await db.query(
    `SELECT c.*,
       (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = c.id) AS members,
       (SELECT COUNT(*) FROM quizzes q WHERE q.class_id = c.id) AS quizzes
     FROM classes c WHERE c.teacher_id = ? ORDER BY c.created_at DESC`,
    [req.user.id]
  );
  res.render('teacher/classes', { title: 'Classes', classes });
}));

router.post('/classes', wrap(async (req, res) => {
  const name = clean(req.body.name, 120);
  if (name.length < 2) {
    req.flash('error', 'Give the class a name.');
    return res.redirect('/teacher/classes');
  }
  const color = H.CLASS_COLORS.includes(req.body.color) ? req.body.color : 'violet';
  const r = await db.query(
    'INSERT INTO classes (teacher_id, name, subject, description, join_code, color) VALUES (?, ?, ?, ?, ?, ?)',
    [req.user.id, name, clean(req.body.subject, 120) || null, clean(req.body.description, 1000) || null, await uniqueJoinCode(), color]
  );
  req.flash('success', `Class "${name}" created. Share the join code with your students!`);
  res.redirect(`/teacher/classes/${r.insertId}`);
}));

router.get('/classes/:id', wrap(async (req, res) => {
  const cls = await ownClass(req, req.params.id);
  if (!cls) return notFound(res, 'Class');
  const members = await db.query(
    `SELECT u.id, u.name, u.email, u.avatar, u.roll_no, u.is_blocked, cm.joined_at,
       (SELECT COUNT(DISTINCT a.quiz_id) FROM attempts a JOIN quizzes q ON q.id = a.quiz_id
          WHERE a.student_id = u.id AND q.class_id = cm.class_id AND a.status = 'submitted') AS done,
       (SELECT AVG(a.score / a.max_score * 100) FROM attempts a JOIN quizzes q ON q.id = a.quiz_id
          WHERE a.student_id = u.id AND q.class_id = cm.class_id AND a.status = 'submitted' AND a.needs_grading = 0 AND a.max_score > 0) AS avg
     FROM class_members cm JOIN users u ON u.id = cm.student_id
     WHERE cm.class_id = ? ORDER BY u.name`,
    [cls.id]
  );
  const quizzes = await db.query(
    `SELECT q.*, (SELECT COUNT(DISTINCT a.student_id) FROM attempts a WHERE a.quiz_id = q.id AND a.status = 'submitted') AS submitted
     FROM quizzes q WHERE q.class_id = ? ORDER BY q.created_at DESC`,
    [cls.id]
  );
  const announcements = await db.query('SELECT * FROM announcements WHERE class_id = ? ORDER BY created_at DESC LIMIT 20', [cls.id]);
  res.render('teacher/class_detail', { title: cls.name, cls, members, quizzes, announcements });
}));

router.post('/classes/:id/edit', wrap(async (req, res) => {
  const cls = await ownClass(req, req.params.id);
  if (!cls) return notFound(res, 'Class');
  const name = clean(req.body.name, 120) || cls.name;
  const color = H.CLASS_COLORS.includes(req.body.color) ? req.body.color : cls.color;
  await db.query('UPDATE classes SET name = ?, subject = ?, description = ?, color = ? WHERE id = ?',
    [name, clean(req.body.subject, 120) || null, clean(req.body.description, 1000) || null, color, cls.id]);
  req.flash('success', 'Class updated.');
  res.redirect(`/teacher/classes/${cls.id}`);
}));

router.post('/classes/:id/code', wrap(async (req, res) => {
  const cls = await ownClass(req, req.params.id);
  if (!cls) return notFound(res, 'Class');
  await db.query('UPDATE classes SET join_code = ? WHERE id = ?', [await uniqueJoinCode(), cls.id]);
  req.flash('success', 'New join code generated. The old one no longer works.');
  res.redirect(`/teacher/classes/${cls.id}`);
}));

router.post('/classes/:id/members/add', wrap(async (req, res) => {
  const cls = await ownClass(req, req.params.id);
  if (!cls) return notFound(res, 'Class');
  const emails = String(req.body.emails || '').split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean).slice(0, 200);
  let added = 0;
  const missing = [];
  for (const email of emails) {
    const s = await db.one("SELECT id FROM users WHERE email = ? AND role = 'student'", [email]);
    if (!s) { missing.push(email); continue; }
    const r = await db.query('INSERT IGNORE INTO class_members (class_id, student_id) VALUES (?, ?)', [cls.id, s.id]);
    if (r.affectedRows) {
      added++;
      await notify(s.id, { type: 'class', title: `You were added to "${cls.name}"`, body: `By ${req.user.name}`, link: `/student/classes/${cls.id}` });
    }
  }
  if (added) req.flash('success', `Added ${added} student${added > 1 ? 's' : ''}.`);
  if (missing.length) req.flash('error', `No student account for: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`);
  if (!added && !missing.length) req.flash('info', 'Those students are already in the class.');
  res.redirect(`/teacher/classes/${cls.id}#members`);
}));

router.post('/classes/:id/members/:sid/remove', wrap(async (req, res) => {
  const cls = await ownClass(req, req.params.id);
  if (!cls) return notFound(res, 'Class');
  await db.query('DELETE FROM class_members WHERE class_id = ? AND student_id = ?', [cls.id, toInt(req.params.sid)]);
  req.flash('success', 'Student removed from the class.');
  res.redirect(`/teacher/classes/${cls.id}#members`);
}));

router.post('/classes/:id/announce', wrap(async (req, res) => {
  const cls = await ownClass(req, req.params.id);
  if (!cls) return notFound(res, 'Class');
  const title = clean(req.body.title, 200);
  const body = clean(req.body.body, 3000);
  if (!title) {
    req.flash('error', 'Announcement needs a title.');
    return res.redirect(`/teacher/classes/${cls.id}`);
  }
  await db.query('INSERT INTO announcements (class_id, teacher_id, title, body) VALUES (?, ?, ?, ?)', [cls.id, req.user.id, title, body || null]);
  await notify(await classMemberIds(cls.id), {
    type: 'announcement', title: `📢 ${cls.name}: ${title}`, body: body.slice(0, 200), link: `/student/classes/${cls.id}`, email: true,
  });
  req.flash('success', 'Announcement posted and students notified.');
  res.redirect(`/teacher/classes/${cls.id}`);
}));

router.post('/classes/:id/announcements/:aid/delete', wrap(async (req, res) => {
  const cls = await ownClass(req, req.params.id);
  if (!cls) return notFound(res, 'Class');
  await db.query('DELETE FROM announcements WHERE id = ? AND class_id = ?', [toInt(req.params.aid), cls.id]);
  res.redirect(`/teacher/classes/${cls.id}`);
}));

router.post('/classes/:id/delete', wrap(async (req, res) => {
  const cls = await ownClass(req, req.params.id);
  if (!cls) return notFound(res, 'Class');
  await db.query('DELETE FROM classes WHERE id = ?', [cls.id]);
  req.flash('success', `Class "${cls.name}" deleted, with its quizzes and results.`);
  res.redirect('/teacher/classes');
}));

// =====================================================================
// Quizzes
// =====================================================================
router.get('/quizzes', wrap(async (req, res) => {
  const quizzes = await db.query(
    `SELECT q.*, c.name AS class_name, c.color,
       (SELECT COUNT(*) FROM questions qs WHERE qs.quiz_id = q.id) AS question_count,
       (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = q.class_id) AS members,
       (SELECT COUNT(DISTINCT a.student_id) FROM attempts a WHERE a.quiz_id = q.id AND a.status = 'submitted') AS submitted
     FROM quizzes q JOIN classes c ON c.id = q.class_id
     WHERE q.teacher_id = ? ORDER BY q.created_at DESC`,
    [req.user.id]
  );
  const now = new Date();
  for (const q of quizzes) q.state = quizState(q, now);
  const filter = ['draft', 'upcoming', 'live', 'ended', 'closed'].includes(req.query.status) ? req.query.status : 'all';
  const counts = { all: quizzes.length, draft: 0, upcoming: 0, live: 0, ended: 0, closed: 0 };
  for (const q of quizzes) {
    const k = q.state.key === 'late' ? 'live' : q.state.key;
    q.group = k;
    counts[k]++;
  }
  res.render('teacher/quizzes', {
    title: 'Quizzes', quizzes: filter === 'all' ? quizzes : quizzes.filter((q) => q.group === filter), filter, counts,
  });
}));

function parseQuizForm(body, classes) {
  const f = {
    class_id: toInt(body.class_id),
    title: clean(body.title, 150),
    description: clean(body.description, 3000) || null,
    time_limit_minutes: Math.max(0, toInt(body.time_limit_minutes, 0)) || null,
    start_time: H.fromInputDT(body.start_time),
    end_time: H.fromInputDT(body.end_time),
    allow_late: body.allow_late ? 1 : 0,
    shuffle_questions: body.shuffle_questions ? 1 : 0,
    shuffle_options: body.shuffle_options ? 1 : 0,
    max_attempts: Math.max(0, Math.min(50, toInt(body.max_attempts, 1))),
    negative_marking: Math.max(0, Math.min(1, Number(body.negative_marking) || 0)),
    pass_percent: Math.max(0, Math.min(100, toInt(body.pass_percent, 40))),
    show_results: ['immediately', 'after_deadline', 'manual'].includes(body.show_results) ? body.show_results : 'immediately',
  };
  let error = null;
  if (!f.title) error = 'Please give the quiz a title.';
  else if (!classes.some((c) => c.id === f.class_id)) error = 'Pick one of your classes.';
  else if (f.start_time && f.end_time && f.end_time <= f.start_time) error = 'The deadline must be after the start time.';
  else if (f.time_limit_minutes && f.time_limit_minutes > 600) error = 'Time limit can be at most 600 minutes.';
  return { f, error };
}

router.get('/quizzes/new', wrap(async (req, res) => {
  const classes = await db.query('SELECT id, name FROM classes WHERE teacher_id = ? ORDER BY name', [req.user.id]);
  if (!classes.length) {
    req.flash('info', 'Create a class first — quizzes belong to a class.');
    return res.redirect('/teacher/classes');
  }
  const quiz = { class_id: toInt(req.query.class) || classes[0].id, max_attempts: 1, pass_percent: 40, show_results: 'immediately', negative_marking: 0 };
  res.render('teacher/quiz_form', { title: 'New quiz', quiz, classes, error: null, isNew: true });
}));

router.post('/quizzes', wrap(async (req, res) => {
  const classes = await db.query('SELECT id, name FROM classes WHERE teacher_id = ?', [req.user.id]);
  const { f, error } = parseQuizForm(req.body, classes);
  if (error) return res.status(400).render('teacher/quiz_form', { title: 'New quiz', quiz: f, classes, error, isNew: true });
  const r = await db.query('INSERT INTO quizzes SET ?', [{ ...f, teacher_id: req.user.id, status: 'draft' }]);
  req.flash('success', 'Quiz created. Now add some questions ✍️');
  res.redirect(`/teacher/quizzes/${r.insertId}/questions`);
}));

router.get('/quizzes/:id/edit', wrap(async (req, res) => {
  const quiz = await ownQuiz(req, req.params.id);
  if (!quiz) return notFound(res, 'Quiz');
  const classes = await db.query('SELECT id, name FROM classes WHERE teacher_id = ? ORDER BY name', [req.user.id]);
  res.render('teacher/quiz_form', { title: 'Edit quiz', quiz, classes, error: null, isNew: false });
}));

router.post('/quizzes/:id/edit', wrap(async (req, res) => {
  const quiz = await ownQuiz(req, req.params.id);
  if (!quiz) return notFound(res, 'Quiz');
  const classes = await db.query('SELECT id, name FROM classes WHERE teacher_id = ?', [req.user.id]);
  const { f, error } = parseQuizForm(req.body, classes);
  if (error) return res.status(400).render('teacher/quiz_form', { title: 'Edit quiz', quiz: { ...quiz, ...f }, classes, error, isNew: false });

  const sameTime = (a, b) => (toDate(a)?.getTime() || 0) === (toDate(b)?.getTime() || 0);
  const now = new Date();
  // Re-arm reminders when the schedule moves.
  if (!sameTime(quiz.start_time, f.start_time)) {
    Object.assign(f, { reminder_60_sent: 0, reminder_10_sent: 0 });
    if (f.start_time && f.start_time > now) f.live_notified = 0;
  }
  if (!sameTime(quiz.end_time, f.end_time)) Object.assign(f, { deadline_reminder_sent: 0, results_notified: 0 });

  await db.query('UPDATE quizzes SET ? WHERE id = ?', [f, quiz.id]);
  req.flash('success', 'Quiz settings saved.');
  res.redirect(`/teacher/quizzes/${quiz.id}/questions`);
}));

router.post('/quizzes/:id/status', wrap(async (req, res) => {
  const quiz = await ownQuiz(req, req.params.id);
  if (!quiz) return notFound(res, 'Quiz');
  const action = req.body.action;
  const back = req.body.back || `/teacher/quizzes/${quiz.id}/questions`;
  const safeBack = back.startsWith('/teacher/') ? back : '/teacher/quizzes';

  if (action === 'publish') {
    const qc = await db.one('SELECT COUNT(*) AS n FROM questions WHERE quiz_id = ?', [quiz.id]);
    if (!qc.n) {
      req.flash('error', 'Add at least one question before publishing.');
      return res.redirect(safeBack);
    }
    const now = new Date();
    const start = toDate(quiz.start_time);
    const isFuture = start && start > now;
    await db.query("UPDATE quizzes SET status = 'published', live_notified = ? WHERE id = ?", [isFuture ? 0 : 1, quiz.id]);
    if (quiz.status === 'draft') {
      await notify(await classMemberIds(quiz.class_id), isFuture
        ? { type: 'quiz', title: `📅 New quiz: "${quiz.title}"`, body: `${quiz.class_name} · opens ${fmtDate(start)}${quiz.end_time ? ` · due ${fmtDate(quiz.end_time)}` : ''}`, link: `/student/quizzes/${quiz.id}`, email: true }
        : { type: 'quiz', title: `🟢 New quiz live: "${quiz.title}"`, body: `${quiz.class_name}${quiz.end_time ? ` · due ${fmtDate(quiz.end_time)}` : ''}`, link: `/student/quizzes/${quiz.id}`, email: true });
    }
    req.flash('success', isFuture ? `Published! It opens ${fmtDate(start)} and students have been notified.` : 'Published! Students have been notified 🚀');
  } else if (action === 'close') {
    await db.query("UPDATE quizzes SET status = 'closed' WHERE id = ?", [quiz.id]);
    req.flash('success', 'Quiz closed. No new attempts can be started.');
  } else if (action === 'reopen') {
    await db.query("UPDATE quizzes SET status = 'published' WHERE id = ?", [quiz.id]);
    req.flash('success', 'Quiz reopened.');
  } else if (action === 'draft') {
    await db.query("UPDATE quizzes SET status = 'draft' WHERE id = ?", [quiz.id]);
    req.flash('success', 'Quiz moved back to drafts (hidden from students).');
  }
  res.redirect(safeBack);
}));

router.post('/quizzes/:id/publish-results', wrap(async (req, res) => {
  const quiz = await ownQuiz(req, req.params.id);
  if (!quiz) return notFound(res, 'Quiz');
  await db.query('UPDATE quizzes SET results_published = 1, results_notified = 1 WHERE id = ?', [quiz.id]);
  await notify(await submittedStudentIds(quiz.id), {
    type: 'result', title: `📊 Results are out: "${quiz.title}"`, body: 'Tap to see your score and the correct answers.', link: '/student/results', email: true,
  });
  req.flash('success', 'Results released to students.');
  res.redirect(`/teacher/quizzes/${quiz.id}/results`);
}));

router.post('/quizzes/:id/duplicate', wrap(async (req, res) => {
  const quiz = await ownQuiz(req, req.params.id);
  if (!quiz) return notFound(res, 'Quiz');
  const copy = {
    class_id: quiz.class_id, teacher_id: req.user.id, title: `${quiz.title} (copy)`.slice(0, 150), description: quiz.description,
    time_limit_minutes: quiz.time_limit_minutes, allow_late: quiz.allow_late, shuffle_questions: quiz.shuffle_questions,
    shuffle_options: quiz.shuffle_options, max_attempts: quiz.max_attempts, negative_marking: quiz.negative_marking,
    pass_percent: quiz.pass_percent, show_results: quiz.show_results, status: 'draft',
  };
  const r = await db.query('INSERT INTO quizzes SET ?', [copy]);
  for (const q of await loadQuestions(quiz.id)) {
    const qr = await db.query(
      'INSERT INTO questions (quiz_id, type, question_text, points, order_index, model_answer, explanation) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [r.insertId, q.type, q.question_text, q.points, q.order_index, q.model_answer, q.explanation]
    );
    for (const o of q.options) {
      await db.query('INSERT INTO question_options (question_id, option_text, is_correct, order_index) VALUES (?, ?, ?, ?)', [qr.insertId, o.option_text, o.is_correct, o.order_index]);
    }
  }
  req.flash('success', 'Quiz duplicated as a draft — set new dates and publish.');
  res.redirect(`/teacher/quizzes/${r.insertId}/edit`);
}));

router.post('/quizzes/:id/delete', wrap(async (req, res) => {
  const quiz = await ownQuiz(req, req.params.id);
  if (!quiz) return notFound(res, 'Quiz');
  await db.query('DELETE FROM quizzes WHERE id = ?', [quiz.id]);
  req.flash('success', `Deleted "${quiz.title}".`);
  res.redirect('/teacher/quizzes');
}));

// =====================================================================
// Questions
// =====================================================================
router.get('/quizzes/:id/questions', wrap(async (req, res) => {
  const quiz = await ownQuiz(req, req.params.id);
  if (!quiz) return notFound(res, 'Quiz');
  const questions = await loadQuestions(quiz.id);
  const attemptsCount = await db.one('SELECT COUNT(*) AS n FROM attempts WHERE quiz_id = ?', [quiz.id]);
  res.render('teacher/quiz_questions', {
    title: quiz.title, quiz, questions, state: quizState(quiz), hasAttempts: attemptsCount.n > 0,
    totalPoints: questions.reduce((s, q) => s + q.points, 0),
  });
}));

// Turns the question form into { q, options, error }
function parseQuestionForm(body) {
  const type = H.QUESTION_TYPES[body.type] ? body.type : 'mcq';
  const q = {
    type,
    question_text: clean(body.question_text, 5000),
    points: Math.max(0.25, Math.min(100, Number(body.points) || 1)),
    model_answer: type === 'short' ? clean(body.model_answer, 1000) || null : null,
    explanation: clean(body.explanation, 2000) || null,
  };
  const correct = [].concat(body.correct ?? []).map(String);
  let options = [];
  if (type === 'truefalse') {
    const ans = body.tf_answer === 'false' ? 'false' : 'true';
    options = [
      { option_text: 'True', is_correct: ans === 'true' ? 1 : 0 },
      { option_text: 'False', is_correct: ans === 'false' ? 1 : 0 },
    ];
  } else if (type === 'mcq' || type === 'multi') {
    const raw = [].concat(body.options ?? []);
    options = raw
      .map((t, i) => ({ option_text: clean(String(t), 500), is_correct: correct.includes(String(i)) ? 1 : 0 }))
      .filter((o) => o.option_text);
  }
  let error = null;
  if (!q.question_text) error = 'Question text is required.';
  else if ((type === 'mcq' || type === 'multi') && options.length < 2) error = 'Add at least two options.';
  else if ((type === 'mcq' || type === 'multi') && !options.some((o) => o.is_correct)) error = 'Mark the correct answer.';
  else if (type === 'mcq' && options.filter((o) => o.is_correct).length > 1) error = 'Multiple choice can have only one correct answer — use "Multiple answers" instead.';
  return { q, options, error };
}

// Re-run auto grading for one question on every submitted attempt (unless a teacher graded it by hand).
async function regradeQuestion(questionId, quiz) {
  const [q] = (await loadQuestions(quiz.id)).filter((x) => x.id === questionId);
  if (!q) return;
  const rows = await db.query(
    `SELECT an.*, a.id AS att_id FROM answers an JOIN attempts a ON a.id = an.attempt_id
     WHERE an.question_id = ? AND a.status = 'submitted' AND an.graded_by IS NULL`,
    [questionId]
  );
  const touched = new Set();
  for (const an of rows) {
    const g = autoGrade(q, an, quiz.negative_marking);
    await db.query('UPDATE answers SET is_correct = ?, points_awarded = ? WHERE id = ?', [g.is_correct, g.points, an.id]);
    touched.add(an.att_id);
  }
  for (const id of touched) await recalcAttempt(id);
}

async function recalcQuiz(quizId) {
  const atts = await db.query("SELECT id FROM attempts WHERE quiz_id = ? AND status = 'submitted'", [quizId]);
  for (const a of atts) await recalcAttempt(a.id);
}

router.post('/quizzes/:id/questions', wrap(async (req, res) => {
  const quiz = await ownQuiz(req, req.params.id);
  if (!quiz) return notFound(res, 'Quiz');
  const { q, options, error } = parseQuestionForm(req.body);
  if (error) {
    req.flash('error', error);
    return res.redirect(`/teacher/quizzes/${quiz.id}/questions#add`);
  }
  const max = await db.one('SELECT COALESCE(MAX(order_index), 0) AS m FROM questions WHERE quiz_id = ?', [quiz.id]);
  const r = await db.query('INSERT INTO questions SET ?', [{ ...q, quiz_id: quiz.id, order_index: max.m + 1 }]);
  for (const [i, o] of options.entries()) {
    await db.query('INSERT INTO question_options (question_id, option_text, is_correct, order_index) VALUES (?, ?, ?, ?)', [r.insertId, o.option_text, o.is_correct, i]);
  }
  req.flash('success', 'Question added ✅');
  res.redirect(`/teacher/quizzes/${quiz.id}/questions#q${r.insertId}`);
}));

router.post('/questions/:qid/edit', wrap(async (req, res) => {
  const existing = await ownQuestion(req, req.params.qid);
  if (!existing) return notFound(res, 'Question');
  const quiz = await ownQuiz(req, existing.quiz_id);
  const { q, options, error } = parseQuestionForm(req.body);
  if (error) {
    req.flash('error', error);
    return res.redirect(`/teacher/quizzes/${quiz.id}/questions#q${existing.id}`);
  }
  await db.query('UPDATE questions SET ? WHERE id = ?', [q, existing.id]);

  // Update options in place (keeps option ids stable so students' saved answers still match).
  const old = await db.query('SELECT id FROM question_options WHERE question_id = ? ORDER BY order_index, id', [existing.id]);
  for (let i = 0; i < Math.max(old.length, options.length); i++) {
    if (i < old.length && i < options.length) {
      await db.query('UPDATE question_options SET option_text = ?, is_correct = ?, order_index = ? WHERE id = ?', [options[i].option_text, options[i].is_correct, i, old[i].id]);
    } else if (i < options.length) {
      await db.query('INSERT INTO question_options (question_id, option_text, is_correct, order_index) VALUES (?, ?, ?, ?)', [existing.id, options[i].option_text, options[i].is_correct, i]);
    } else {
      await db.query('DELETE FROM question_options WHERE id = ?', [old[i].id]);
    }
  }
  await regradeQuestion(existing.id, quiz);
  req.flash('success', 'Question updated (and existing submissions re-graded).');
  res.redirect(`/teacher/quizzes/${quiz.id}/questions#q${existing.id}`);
}));

router.post('/questions/:qid/delete', wrap(async (req, res) => {
  const existing = await ownQuestion(req, req.params.qid);
  if (!existing) return notFound(res, 'Question');
  await db.query('DELETE FROM questions WHERE id = ?', [existing.id]);
  await recalcQuiz(existing.quiz_id);
  req.flash('success', 'Question deleted.');
  res.redirect(`/teacher/quizzes/${existing.quiz_id}/questions`);
}));

router.post('/questions/:qid/move', wrap(async (req, res) => {
  const existing = await ownQuestion(req, req.params.qid);
  if (!existing) return notFound(res, 'Question');
  const list = await db.query('SELECT id FROM questions WHERE quiz_id = ? ORDER BY order_index, id', [existing.quiz_id]);
  const ids = list.map((r) => r.id);
  const i = ids.indexOf(existing.id);
  const j = req.body.dir === 'up' ? i - 1 : i + 1;
  if (j >= 0 && j < ids.length) [ids[i], ids[j]] = [ids[j], ids[i]];
  for (const [k, id] of ids.entries()) await db.query('UPDATE questions SET order_index = ? WHERE id = ?', [k + 1, id]);
  res.redirect(`/teacher/quizzes/${existing.quiz_id}/questions#q${existing.id}`);
}));

// Bulk import from plain text. Format:
//   1. Question text            (blank line between questions)
//   a) option
//   *b) correct option          (* marks correct; several * = multiple answers)
//   = short answer|alternative  (line starting with "=" makes it a short-answer question)
//   T / F                       (a line "Answer: True" or "Answer: False" makes it True/False)
router.post('/quizzes/:id/import', wrap(async (req, res) => {
  const quiz = await ownQuiz(req, req.params.id);
  if (!quiz) return notFound(res, 'Quiz');
  const points = Math.max(0.25, Number(req.body.points) || 1);
  const blocks = String(req.body.text || '').replace(/\r/g, '').split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const max = await db.one('SELECT COALESCE(MAX(order_index), 0) AS m FROM questions WHERE quiz_id = ?', [quiz.id]);
  let order = max.m;
  let added = 0;
  const skipped = [];
  for (const [bi, block] of blocks.entries()) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const text = lines.shift().replace(/^(q(uestion)?\s*)?\d+[.)]\s*/i, '').replace(/^q[:.]\s*/i, '');
    let type = 'mcq';
    let model = null;
    const options = [];
    for (const l of lines) {
      const tf = l.match(/^ans(wer)?\s*[:=-]\s*(true|false|t|f)$/i);
      if (tf) {
        type = 'truefalse';
        const isTrue = /^t/i.test(tf[2]);
        options.length = 0;
        options.push({ option_text: 'True', is_correct: isTrue ? 1 : 0 }, { option_text: 'False', is_correct: isTrue ? 0 : 1 });
        continue;
      }
      if (l.startsWith('=')) { type = 'short'; model = l.slice(1).trim() || null; continue; }
      const m = l.match(/^(\*)?\s*(?:[a-h]|\d)[.)]\s*(.+)$/i) || l.match(/^(\*)?\s*-\s*(.+)$/);
      if (m) options.push({ option_text: m[2].trim().slice(0, 500), is_correct: m[1] ? 1 : 0 });
    }
    const nCorrect = options.filter((o) => o.is_correct).length;
    if (type === 'mcq' && nCorrect > 1) type = 'multi';
    if (!text || ((type === 'mcq' || type === 'multi') && (options.length < 2 || !nCorrect))) { skipped.push(bi + 1); continue; }
    const r = await db.query('INSERT INTO questions SET ?', [{
      quiz_id: quiz.id, type, question_text: text.slice(0, 5000), points, order_index: ++order, model_answer: type === 'short' ? model : null,
    }]);
    if (type !== 'short') {
      for (const [i, o] of options.entries()) {
        await db.query('INSERT INTO question_options (question_id, option_text, is_correct, order_index) VALUES (?, ?, ?, ?)', [r.insertId, o.option_text, o.is_correct, i]);
      }
    }
    added++;
  }
  if (added) req.flash('success', `Imported ${added} question${added > 1 ? 's' : ''} 🎉`);
  if (skipped.length) req.flash('error', `Skipped question block(s) #${skipped.join(', #')} — check the options and the * for the correct answer.`);
  if (!added && !skipped.length) req.flash('error', 'Nothing to import.');
  res.redirect(`/teacher/quizzes/${quiz.id}/questions`);
}));

// =====================================================================
// Results & analytics
// =====================================================================
async function quizResults(quiz) {
  const members = await db.query(
    `SELECT u.id, u.name, u.email, u.avatar, u.roll_no FROM class_members cm JOIN users u ON u.id = cm.student_id
     WHERE cm.class_id = ? ORDER BY u.name`,
    [quiz.class_id]
  );
  const attempts = await db.query(
    `SELECT a.*, u.name AS student_name, u.email, u.avatar, u.roll_no FROM attempts a JOIN users u ON u.id = a.student_id
     WHERE a.quiz_id = ? ORDER BY a.submitted_at DESC, a.started_at DESC`,
    [quiz.id]
  );
  const byStudent = new Map();
  for (const a of attempts) {
    a.pct = pct(a.score, a.max_score);
    if (!byStudent.has(a.student_id)) {
      byStudent.set(a.student_id, { id: a.student_id, name: a.student_name, email: a.email, avatar: a.avatar, roll_no: a.roll_no, attempts: [] });
    }
    byStudent.get(a.student_id).attempts.push(a);
  }
  const rows = [];
  for (const s of byStudent.values()) {
    const done = s.attempts.filter((a) => a.status === 'submitted');
    s.inProgress = s.attempts.some((a) => a.status === 'in_progress');
    s.submittedCount = done.length;
    s.best = done.filter((a) => !a.needs_grading).sort((a, b) => b.pct - a.pct)[0] || null;
    s.latest = done[0] || null;
    s.late = done.some((a) => a.is_late);
    s.needsGrading = done.some((a) => a.needs_grading);
    s.tabSwitches = Math.max(0, ...s.attempts.map((a) => a.tab_switches));
    rows.push(s);
  }
  const submitted = rows.filter((r) => r.submittedCount > 0).sort((a, b) => (b.best?.pct ?? -1) - (a.best?.pct ?? -1));
  const submittedIds = new Set(submitted.map((r) => r.id));
  const notSubmitted = members.filter((m) => !submittedIds.has(m.id))
    .map((m) => ({ ...m, inProgress: byStudent.get(m.id)?.inProgress || false }));
  const late = submitted.filter((r) => r.late);

  const scores = submitted.filter((r) => r.best).map((r) => r.best.pct);
  const summary = {
    members: members.length,
    submitted: submitted.length,
    avg: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0,
    high: scores.length ? Math.max(...scores) : 0,
    low: scores.length ? Math.min(...scores) : 0,
    passRate: scores.length ? Math.round((scores.filter((s) => s >= quiz.pass_percent).length / scores.length) * 100) : 0,
    pending: submitted.filter((r) => r.needsGrading).length,
  };
  const buckets = [0, 0, 0, 0, 0];
  for (const s of scores) buckets[Math.min(4, Math.floor(s / 20))]++;

  return { members, attempts, submitted, notSubmitted, late, summary, buckets };
}

router.get('/quizzes/:id/results', wrap(async (req, res) => {
  const quiz = await ownQuiz(req, req.params.id);
  if (!quiz) return notFound(res, 'Quiz');
  const data = await quizResults(quiz);
  const questions = await loadQuestions(quiz.id);
  const stats = await db.query(
    `SELECT an.question_id, COUNT(*) AS answered, SUM(an.is_correct = 1) AS correct, AVG(an.points_awarded) AS avg_points
     FROM answers an JOIN attempts a ON a.id = an.attempt_id
     WHERE a.quiz_id = ? AND a.status = 'submitted' GROUP BY an.question_id`,
    [quiz.id]
  );
  const optionPicks = await db.query(
    `SELECT an.question_id, an.selected_options FROM answers an JOIN attempts a ON a.id = an.attempt_id
     WHERE a.quiz_id = ? AND a.status = 'submitted' AND an.selected_options IS NOT NULL`,
    [quiz.id]
  );
  const picks = {};
  for (const r of optionPicks) {
    for (const id of String(r.selected_options).split(',').map(Number).filter(Boolean)) picks[id] = (picks[id] || 0) + 1;
  }
  const byQ = new Map(stats.map((s) => [s.question_id, s]));
  const analysis = questions.map((q, i) => {
    const s = byQ.get(q.id) || { answered: 0, correct: 0 };
    return { ...q, n: i + 1, answered: s.answered, correctPct: s.answered ? Math.round((Number(s.correct) / s.answered) * 100) : null, picks };
  });
  res.render('teacher/results', {
    title: `Results · ${quiz.title}`, quiz, state: quizState(quiz), ...data, analysis, resultsVisible: canSeeResults(quiz),
    tab: ['submitted', 'missing', 'late', 'questions'].includes(req.query.tab) ? req.query.tab : 'submitted',
  });
}));

router.get('/quizzes/:id/export.csv', wrap(async (req, res) => {
  const quiz = await ownQuiz(req, req.params.id);
  if (!quiz) return notFound(res, 'Quiz');
  const { submitted, notSubmitted } = await quizResults(quiz);
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Name', 'Email', 'Roll', 'Status', 'Attempts', 'Best score', 'Max score', 'Best %', 'Passed', 'Last submitted', 'Late', 'Tab switches'].map(cell).join(',')];
  for (const r of submitted) {
    lines.push([
      r.name, r.email, r.roll_no, r.needsGrading && !r.best ? 'Awaiting grading' : 'Submitted', r.submittedCount,
      r.best ? fmtScore(r.best.score) : '', r.best ? fmtScore(r.best.max_score) : '', r.best ? r.best.pct : '',
      r.best ? (r.best.pct >= quiz.pass_percent ? 'Yes' : 'No') : '', r.latest ? fmtDate(r.latest.submitted_at) : '',
      r.late ? 'Yes' : 'No', r.tabSwitches,
    ].map(cell).join(','));
  }
  for (const m of notSubmitted) lines.push([m.name, m.email, m.roll_no, 'Not submitted', 0, '', '', '', '', '', '', ''].map(cell).join(','));
  const filename = `${quiz.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') || 'quiz'}_results.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send('﻿' + lines.join('\r\n'));
}));

// =====================================================================
// Grading
// =====================================================================
router.get('/grading', wrap(async (req, res) => {
  const pending = await db.query(
    `SELECT a.*, u.name AS student_name, u.avatar, q.title, c.name AS class_name FROM attempts a
     JOIN quizzes q ON q.id = a.quiz_id JOIN classes c ON c.id = q.class_id JOIN users u ON u.id = a.student_id
     WHERE q.teacher_id = ? AND a.status = 'submitted' AND a.needs_grading = 1 ORDER BY a.submitted_at ASC`,
    [req.user.id]
  );
  res.render('teacher/grading', { title: 'Grading queue', pending });
}));

async function ownAttempt(req, id) {
  return db.one(
    `SELECT a.*, q.title, q.teacher_id, q.class_id, q.negative_marking, q.pass_percent, q.show_results, q.results_published,
            q.end_time, q.status AS quiz_status, u.name AS student_name, u.email AS student_email, u.avatar, u.roll_no
     FROM attempts a JOIN quizzes q ON q.id = a.quiz_id JOIN users u ON u.id = a.student_id
     WHERE a.id = ? AND q.teacher_id = ?`,
    [toInt(id), req.user.id]
  );
}

router.get('/attempts/:id', wrap(async (req, res) => {
  const attempt = await ownAttempt(req, req.params.id);
  if (!attempt) return notFound(res, 'Attempt');
  const questions = await questionsForAttempt(attempt);
  const answers = await db.query('SELECT * FROM answers WHERE attempt_id = ?', [attempt.id]);
  const byQ = new Map(answers.map((a) => [a.question_id, a]));
  const next = await db.one(
    `SELECT a.id FROM attempts a JOIN quizzes q ON q.id = a.quiz_id
     WHERE q.teacher_id = ? AND a.status = 'submitted' AND a.needs_grading = 1 AND a.id <> ? ORDER BY a.submitted_at ASC LIMIT 1`,
    [req.user.id, attempt.id]
  );
  res.render('teacher/grade_attempt', { title: `Grade · ${attempt.student_name}`, attempt, questions, byQ, nextId: next?.id || null });
}));

router.post('/attempts/:id/grade', wrap(async (req, res) => {
  const attempt = await ownAttempt(req, req.params.id);
  if (!attempt) return notFound(res, 'Attempt');
  if (attempt.status !== 'submitted') {
    req.flash('error', 'This attempt is still in progress.');
    return res.redirect(`/teacher/attempts/${attempt.id}`);
  }
  const wasPending = attempt.needs_grading;
  const questions = await questionsForAttempt(attempt);
  const pts = req.body.points || {};
  const fb = req.body.feedback || {};
  const now = new Date();
  for (const q of questions) {
    const raw = pts[`q${q.id}`];
    const feedback = clean(fb[`q${q.id}`] || '', 500) || null;
    if (raw === undefined || raw === '') {
      if (feedback !== null) await db.query('UPDATE answers SET feedback = ? WHERE attempt_id = ? AND question_id = ?', [feedback, attempt.id, q.id]);
      continue;
    }
    const p = Math.max(-q.points, Math.min(q.points, Number(raw)));
    if (!Number.isFinite(p)) continue;
    await db.query(
      `INSERT INTO answers (attempt_id, question_id, points_awarded, is_correct, feedback, graded_by, graded_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         graded_by = IF(points_awarded <=> VALUES(points_awarded), graded_by, VALUES(graded_by)),
         graded_at = IF(points_awarded <=> VALUES(points_awarded), graded_at, VALUES(graded_at)),
         points_awarded = VALUES(points_awarded), is_correct = VALUES(is_correct), feedback = VALUES(feedback)`,
      [attempt.id, q.id, p, p >= q.points ? 1 : 0, feedback, req.user.id, now]
    );
  }
  const r = await recalcAttempt(attempt.id);
  if (wasPending && !r.needs && canSeeResults({ ...attempt, status: attempt.quiz_status })) {
    await notify(attempt.student_id, {
      type: 'result', title: `✅ Graded: "${attempt.title}"`,
      body: `You scored ${fmtScore(r.score)}/${fmtScore(r.max)} (${pct(r.score, r.max)}%).`, link: `/student/attempts/${attempt.id}`,
    });
  }
  req.flash('success', r.needs ? 'Saved. Some answers still need a grade.' : `Grades saved — ${fmtScore(r.score)}/${fmtScore(r.max)} ✅`);
  if (req.body.next && !r.needs) return res.redirect(`/teacher/attempts/${req.body.next}`);
  res.redirect(`/teacher/attempts/${attempt.id}`);
}));

// =====================================================================
// Users (teachers are the admins)
// =====================================================================
router.get('/users', wrap(async (req, res) => {
  const q = clean(req.query.q || '', 100);
  const role = ['student', 'teacher'].includes(req.query.role) ? req.query.role : '';
  const where = [];
  const params = [];
  if (q) { where.push('(u.name LIKE ? OR u.email LIKE ? OR u.roll_no LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (role) { where.push('u.role = ?'); params.push(role); }
  const users = await db.query(
    `SELECT u.id, u.name, u.email, u.role, u.avatar, u.roll_no, u.institution, u.is_blocked, u.created_at, u.last_login,
       (SELECT COUNT(*) FROM class_members cm WHERE cm.student_id = u.id) AS class_count,
       (SELECT COUNT(*) FROM attempts a WHERE a.student_id = u.id AND a.status = 'submitted') AS attempt_count,
       (SELECT COUNT(*) FROM classes c WHERE c.teacher_id = u.id) AS teaches
     FROM users u ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY u.role DESC, u.created_at DESC LIMIT 300`,
    params
  );
  const counts = await db.one("SELECT SUM(role = 'student') AS students, SUM(role = 'teacher') AS teachers, SUM(is_blocked) AS blocked FROM users");
  res.render('teacher/users', { title: 'Users', users, q, role, counts });
}));

async function targetStudent(req, res) {
  const u = await db.one('SELECT * FROM users WHERE id = ?', [toInt(req.params.id)]);
  if (!u || u.role !== 'student') {
    req.flash('error', 'Only student accounts can be managed here.');
    res.redirect('/teacher/users');
    return null;
  }
  return u;
}

router.post('/users/:id/block', wrap(async (req, res) => {
  const u = await targetStudent(req, res);
  if (!u) return;
  await db.query('UPDATE users SET is_blocked = ? WHERE id = ?', [u.is_blocked ? 0 : 1, u.id]);
  req.flash('success', u.is_blocked ? `${u.name} unblocked.` : `${u.name} blocked — they can no longer log in.`);
  res.redirect(req.body.back && req.body.back.startsWith('/') ? req.body.back : '/teacher/users');
}));

router.post('/users/:id/reset-password', wrap(async (req, res) => {
  const u = await targetStudent(req, res);
  if (!u) return;
  const temp = crypto.randomBytes(4).toString('hex');
  await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(temp, 10), u.id]);
  req.flash('success', `Temporary password for ${u.name}: ${temp} — ask them to change it in Settings.`);
  res.redirect(req.body.back && req.body.back.startsWith('/') ? req.body.back : '/teacher/users');
}));

router.post('/users/:id/delete', wrap(async (req, res) => {
  const u = await targetStudent(req, res);
  if (!u) return;
  await db.query('DELETE FROM users WHERE id = ?', [u.id]);
  req.flash('success', `Deleted ${u.name}'s account and results.`);
  res.redirect('/teacher/users');
}));

module.exports = router;
