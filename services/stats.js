// Numbers for dashboards and profile pages.
const db = require('../config/db');
const { canSeeResults, pct, badges } = require('../utils/helpers');

async function studentStats(studentId) {
  const cls = await db.one('SELECT COUNT(*) AS n FROM class_members WHERE student_id = ?', [studentId]);
  const attempts = await db.query(
    `SELECT a.*, q.title, q.show_results, q.results_published, q.end_time, q.status AS quiz_status, q.pass_percent,
            c.name AS class_name, c.id AS class_id
     FROM attempts a JOIN quizzes q ON q.id = a.quiz_id JOIN classes c ON c.id = q.class_id
     WHERE a.student_id = ? AND a.status = 'submitted'
     ORDER BY a.submitted_at ASC`,
    [studentId]
  );

  const now = new Date();
  for (const a of attempts) {
    a.visible = canSeeResults({ ...a, status: a.quiz_status }, now) && !a.needs_grading;
    a.pct = pct(a.score, a.max_score);
  }
  const visible = attempts.filter((a) => a.visible);

  // Best attempt per quiz counts towards the averages.
  const best = new Map();
  for (const a of visible) {
    const cur = best.get(a.quiz_id);
    if (!cur || a.pct > cur.pct) best.set(a.quiz_id, a);
  }
  const bestList = [...best.values()];
  const submittedQuizzes = new Set(attempts.map((a) => a.quiz_id)).size;
  const avg = bestList.length ? Math.round(bestList.reduce((s, a) => s + a.pct, 0) / bestList.length) : 0;
  const top = bestList.length ? Math.max(...bestList.map((a) => a.pct)) : 0;
  const passed = bestList.filter((a) => a.pct >= (a.pass_percent || 40)).length;

  const s = {
    classes: cls.n,
    submitted: submittedQuizzes,
    attemptsCount: attempts.length,
    avg,
    best: top,
    passed,
    graded: bestList.length,
    perfect: bestList.filter((a) => a.pct === 100).length,
    late: attempts.filter((a) => a.is_late).length,
    pending: attempts.filter((a) => !a.visible).length,
  };
  s.badges = badges(s);
  s.chart = visible.slice(-12).map((a) => ({ label: a.title.length > 18 ? a.title.slice(0, 17) + '…' : a.title, value: a.pct }));
  s.attempts = attempts.slice().reverse();
  return s;
}

async function teacherStats(teacherId) {
  const [cls, students, quizzes, subs, pending] = await Promise.all([
    db.one('SELECT COUNT(*) AS n FROM classes WHERE teacher_id = ?', [teacherId]),
    db.one(
      `SELECT COUNT(DISTINCT cm.student_id) AS n FROM class_members cm JOIN classes c ON c.id = cm.class_id WHERE c.teacher_id = ?`,
      [teacherId]
    ),
    db.query('SELECT status, COUNT(*) AS n FROM quizzes WHERE teacher_id = ? GROUP BY status', [teacherId]),
    db.one(
      `SELECT COUNT(*) AS n, AVG(CASE WHEN a.needs_grading = 0 AND a.max_score > 0 THEN a.score / a.max_score * 100 END) AS avg
       FROM attempts a JOIN quizzes q ON q.id = a.quiz_id WHERE q.teacher_id = ? AND a.status = 'submitted'`,
      [teacherId]
    ),
    db.one(
      `SELECT COUNT(*) AS n FROM attempts a JOIN quizzes q ON q.id = a.quiz_id
       WHERE q.teacher_id = ? AND a.status = 'submitted' AND a.needs_grading = 1`,
      [teacherId]
    ),
  ]);
  const byStatus = { draft: 0, published: 0, closed: 0 };
  for (const r of quizzes) byStatus[r.status] = r.n;

  const perQuiz = await db.query(
    `SELECT q.id, q.title, COUNT(a.id) AS n,
            AVG(CASE WHEN a.needs_grading = 0 AND a.max_score > 0 THEN a.score / a.max_score * 100 END) AS avg
     FROM quizzes q JOIN attempts a ON a.quiz_id = q.id AND a.status = 'submitted'
     WHERE q.teacher_id = ? GROUP BY q.id ORDER BY q.created_at DESC LIMIT 8`,
    [teacherId]
  );

  return {
    classes: cls.n,
    students: students.n,
    quizzes: byStatus.draft + byStatus.published + byStatus.closed,
    byStatus,
    submissions: subs.n,
    avg: subs.avg === null ? 0 : Math.round(Number(subs.avg)),
    pending: pending.n,
    chart: perQuiz.reverse().map((q) => ({
      label: q.title.length > 18 ? q.title.slice(0, 17) + '…' : q.title,
      value: q.avg === null ? 0 : Math.round(Number(q.avg)),
      n: q.n,
    })),
  };
}

module.exports = { studentStats, teacherStats };
