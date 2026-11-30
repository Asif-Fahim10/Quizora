// Loading quizzes, grading answers and finalising attempts.
const db = require('../config/db');
const { notify } = require('./notify');
const { canSeeResults, fmtScore, pct, toDate } = require('../utils/helpers');

// Quiz + its questions (each with an `options` array), in teacher order.
async function loadQuestions(quizId) {
  const questions = await db.query('SELECT * FROM questions WHERE quiz_id = ? ORDER BY order_index, id', [quizId]);
  if (!questions.length) return [];
  const options = await db.query(
    'SELECT * FROM question_options WHERE question_id IN (?) ORDER BY order_index, id',
    [questions.map((q) => q.id)]
  );
  for (const q of questions) {
    q.points = Number(q.points);
    q.options = options.filter((o) => o.question_id === q.id);
  }
  return questions;
}

// Questions arranged the way a given attempt saw them (shuffled order is stored on the attempt).
async function questionsForAttempt(attempt) {
  const all = await loadQuestions(attempt.quiz_id);
  const byId = new Map(all.map((q) => [q.id, q]));
  let order = [];
  try { order = JSON.parse(attempt.question_order || '[]'); } catch { order = []; }
  let optOrder = {};
  try { optOrder = JSON.parse(attempt.option_order || '{}'); } catch { optOrder = {}; }

  const list = order.length ? order.map((id) => byId.get(id)).filter(Boolean) : all;
  return list.map((q) => {
    const ord = optOrder[q.id];
    if (!ord) return q;
    const oById = new Map(q.options.map((o) => [o.id, o]));
    const sorted = ord.map((id) => oById.get(id)).filter(Boolean);
    // Options added after the attempt started are appended at the end.
    for (const o of q.options) if (!ord.includes(o.id)) sorted.push(o);
    return { ...q, options: sorted };
  });
}

const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const parseSelected = (s) => String(s || '').split(',').map(Number).filter(Boolean);

// Returns { is_correct, points } — points is null when a teacher must grade by hand.
function autoGrade(q, answer, negativeMarking) {
  const neg = Number(negativeMarking) || 0;
  if (q.type === 'short') {
    const text = norm(answer?.answer_text);
    if (!text) return { is_correct: 0, points: 0 };
    if (!q.model_answer || !q.model_answer.trim()) return { is_correct: null, points: null };
    const accepted = q.model_answer.split('|').map(norm).filter(Boolean);
    const ok = accepted.includes(text);
    return { is_correct: ok ? 1 : 0, points: ok ? q.points : 0 };
  }
  const selected = parseSelected(answer?.selected_options);
  if (!selected.length) return { is_correct: 0, points: 0 };
  const correct = q.options.filter((o) => o.is_correct).map((o) => o.id);
  const ok = selected.length === correct.length && selected.every((id) => correct.includes(id));
  if (ok) return { is_correct: 1, points: q.points };
  return { is_correct: 0, points: neg ? -Math.round(q.points * neg * 100) / 100 : 0 };
}

// Sum the points on an attempt and update its score / grading flag.
async function recalcAttempt(attemptId) {
  const attempt = await db.one('SELECT * FROM attempts WHERE id = ?', [attemptId]);
  if (!attempt) return null;
  const questions = await questionsForAttempt(attempt);
  const answers = await db.query('SELECT * FROM answers WHERE attempt_id = ?', [attemptId]);
  const byQ = new Map(answers.map((a) => [a.question_id, a]));
  let total = 0;
  let max = 0;
  let needs = 0;
  for (const q of questions) {
    max += q.points;
    const a = byQ.get(q.id);
    if (!a || a.points_awarded === null) {
      if (q.type === 'short' && a && norm(a.answer_text)) needs = 1;
      continue;
    }
    total += Number(a.points_awarded);
  }
  total = Math.max(0, Math.round(total * 100) / 100);
  await db.query('UPDATE attempts SET score = ?, max_score = ?, needs_grading = ? WHERE id = ?', [total, max, needs, attemptId]);
  return { score: total, max, needs };
}

/**
 * Close an in-progress attempt, auto-grade every answer and send notifications.
 * Safe to call twice (only the first call does anything).
 */
async function finalizeAttempt(attemptId, { auto = false } = {}) {
  const attempt = await db.one('SELECT * FROM attempts WHERE id = ?', [attemptId]);
  if (!attempt || attempt.status !== 'in_progress') return null;

  const now = new Date();
  const deadline = toDate(attempt.deadline_at);
  const submittedAt = auto && deadline && deadline < now ? deadline : now;

  // Claim the attempt first so a timer auto-submit and a manual submit can't both run.
  const claim = await db.query(
    "UPDATE attempts SET status = 'submitted', submitted_at = ?, auto_submitted = ? WHERE id = ? AND status = 'in_progress'",
    [submittedAt, auto ? 1 : 0, attemptId]
  );
  if (!claim.affectedRows) return null;

  const quiz = await db.one(
    'SELECT q.*, c.name AS class_name FROM quizzes q JOIN classes c ON c.id = q.class_id WHERE q.id = ?',
    [attempt.quiz_id]
  );
  const questions = await questionsForAttempt(attempt);
  const answers = await db.query('SELECT * FROM answers WHERE attempt_id = ?', [attemptId]);
  const byQ = new Map(answers.map((a) => [a.question_id, a]));

  for (const q of questions) {
    const a = byQ.get(q.id);
    const g = autoGrade(q, a, quiz.negative_marking);
    await db.query(
      `INSERT INTO answers (attempt_id, question_id, is_correct, points_awarded) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE is_correct = VALUES(is_correct), points_awarded = VALUES(points_awarded)`,
      [attemptId, q.id, g.is_correct, g.points]
    );
  }

  const end = toDate(quiz.end_time);
  const isLate = end && submittedAt > end ? 1 : 0;
  await db.query('UPDATE attempts SET is_late = ? WHERE id = ?', [isLate, attemptId]);
  const { score, max, needs } = await recalcAttempt(attemptId);

  const student = await db.one('SELECT name FROM users WHERE id = ?', [attempt.student_id]);
  await notify(quiz.teacher_id, {
    type: needs ? 'grading' : 'submission',
    title: `${student?.name || 'A student'} submitted "${quiz.title}"`,
    body: needs
      ? 'Contains short answers waiting for your grade.'
      : `Score: ${fmtScore(score)}/${fmtScore(max)} (${pct(score, max)}%)${isLate ? ' · late' : ''}`,
    link: needs ? `/teacher/attempts/${attemptId}` : `/teacher/quizzes/${quiz.id}/results`,
  });

  if (!needs && canSeeResults(quiz)) {
    await notify(attempt.student_id, {
      type: 'result',
      title: `Result: ${quiz.title}`,
      body: `You scored ${fmtScore(score)}/${fmtScore(max)} (${pct(score, max)}%).`,
      link: `/student/attempts/${attemptId}`,
    });
  }
  return { score, max, needs };
}

// Effective cut-off for a new attempt: time limit and/or quiz deadline (unless late work is allowed).
function attemptDeadline(quiz, startedAt) {
  const limits = [];
  if (quiz.time_limit_minutes) limits.push(new Date(startedAt.getTime() + quiz.time_limit_minutes * 60000));
  const end = toDate(quiz.end_time);
  if (end && !quiz.allow_late && end > startedAt) limits.push(end);
  if (!limits.length) return null;
  return new Date(Math.min(...limits.map((d) => d.getTime())));
}

module.exports = { loadQuestions, questionsForAttempt, autoGrade, recalcAttempt, finalizeAttempt, attemptDeadline, parseSelected };
