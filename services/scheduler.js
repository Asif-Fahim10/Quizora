// Runs every minute: quiz reminders, "now live" alerts, deadline warnings,
// result releases, and closing attempts whose time has run out.
const cron = require('node-cron');
const db = require('../config/db');
const { notify, classMemberIds, pendingStudentIds, submittedStudentIds } = require('./notify');
const { finalizeAttempt } = require('./grading');
const { fmtTime } = require('../utils/helpers');

const minsUntil = (d) => Math.max(1, Math.round((new Date(d).getTime() - Date.now()) / 60000));

async function tick() {
  const now = new Date();
  const in10 = new Date(now.getTime() + 10 * 60000);
  const in60 = new Date(now.getTime() + 60 * 60000);

  // 1) Starting within 10 minutes
  const soon = await db.query(
    `SELECT * FROM quizzes WHERE status = 'published' AND reminder_10_sent = 0
       AND start_time IS NOT NULL AND start_time > ? AND start_time <= ?`,
    [now, in10]
  );
  for (const q of soon) {
    await db.query('UPDATE quizzes SET reminder_10_sent = 1, reminder_60_sent = 1 WHERE id = ?', [q.id]);
    await notify(await classMemberIds(q.class_id), {
      type: 'reminder',
      title: `⏰ "${q.title}" starts in ${minsUntil(q.start_time)} min`,
      body: `Get ready! It opens at ${fmtTime(q.start_time)}.`,
      link: `/student/quizzes/${q.id}`,
      email: true,
    });
  }

  // 2) Starting within an hour
  const hour = await db.query(
    `SELECT * FROM quizzes WHERE status = 'published' AND reminder_60_sent = 0
       AND start_time IS NOT NULL AND start_time > ? AND start_time <= ?`,
    [in10, in60]
  );
  for (const q of hour) {
    await db.query('UPDATE quizzes SET reminder_60_sent = 1 WHERE id = ?', [q.id]);
    await notify(await classMemberIds(q.class_id), {
      type: 'reminder',
      title: `📅 "${q.title}" starts in ${minsUntil(q.start_time)} min`,
      body: `Opens at ${fmtTime(q.start_time)}.`,
      link: `/student/quizzes/${q.id}`,
      email: true,
    });
  }

  // 3) Now live
  const live = await db.query(
    `SELECT * FROM quizzes WHERE status = 'published' AND live_notified = 0
       AND (start_time IS NULL OR start_time <= ?) AND (end_time IS NULL OR end_time > ?)`,
    [now, now]
  );
  for (const q of live) {
    await db.query('UPDATE quizzes SET live_notified = 1 WHERE id = ?', [q.id]);
    await notify(await classMemberIds(q.class_id), {
      type: 'quiz',
      title: `🟢 "${q.title}" is live now`,
      body: q.end_time ? `Submit before ${fmtTime(q.end_time)}.` : 'Good luck!',
      link: `/student/quizzes/${q.id}`,
    });
  }

  // 4) Deadline within an hour — only students who haven't submitted
  const due = await db.query(
    `SELECT * FROM quizzes WHERE status = 'published' AND deadline_reminder_sent = 0
       AND (start_time IS NULL OR start_time <= ?) AND end_time IS NOT NULL AND end_time > ? AND end_time <= ?`,
    [now, now, in60]
  );
  for (const q of due) {
    await db.query('UPDATE quizzes SET deadline_reminder_sent = 1 WHERE id = ?', [q.id]);
    await notify(await pendingStudentIds(q.id, q.class_id), {
      type: 'deadline',
      title: `⚠️ "${q.title}" is due in ${minsUntil(q.end_time)} min`,
      body: "You haven't submitted yet.",
      link: `/student/quizzes/${q.id}`,
      email: true,
    });
  }

  // 5) Results released after the deadline
  const released = await db.query(
    `SELECT * FROM quizzes WHERE status IN ('published','closed') AND show_results = 'after_deadline'
       AND results_notified = 0 AND end_time IS NOT NULL AND end_time <= ?`,
    [now]
  );
  for (const q of released) {
    await db.query('UPDATE quizzes SET results_notified = 1 WHERE id = ?', [q.id]);
    await notify(await submittedStudentIds(q.id), {
      type: 'result',
      title: `📊 Results are out: "${q.title}"`,
      body: 'Tap to see your score and the correct answers.',
      link: '/student/results',
      email: true,
    });
  }

  // 6) Close attempts whose timer or deadline has passed (e.g. browser closed mid-quiz)
  const expired = await db.query(
    "SELECT id FROM attempts WHERE status = 'in_progress' AND deadline_at IS NOT NULL AND deadline_at <= ?",
    [now]
  );
  for (const a of expired) await finalizeAttempt(a.id, { auto: true });
}

function start() {
  let running = false;
  cron.schedule('* * * * *', async () => {
    if (running) return;
    running = true;
    try { await tick(); } catch (e) { console.error('[scheduler]', e); } finally { running = false; }
  });
  // Also run once shortly after boot.
  setTimeout(() => tick().catch((e) => console.error('[scheduler]', e)), 3000);
}

module.exports = { start, tick };
