// In-app notifications: saved in the DB, pushed live over Socket.IO, and optionally emailed.
const db = require('../config/db');
const mailer = require('./mailer');

let io = null;
const setIO = (server) => { io = server; };

/**
 * notify(userIds, { type, title, body, link, email })
 * type: info | quiz | reminder | deadline | result | submission | grading | announcement | class
 */
async function notify(userIds, { type = 'info', title, body = '', link = null, email = false }) {
  const ids = [...new Set([].concat(userIds).map(Number).filter(Boolean))];
  if (!ids.length || !title) return;

  await db.query(
    'INSERT INTO notifications (user_id, type, title, body, link) VALUES ?',
    [ids.map((id) => [id, type, title.slice(0, 200), String(body).slice(0, 500), link])]
  );

  if (io) {
    for (const id of ids) io.to(`user:${id}`).emit('notification', { type, title, body, link });
  }

  if (email && mailer.enabled) {
    const users = await db.query('SELECT email FROM users WHERE id IN (?) AND is_blocked = 0', [ids]);
    for (const u of users) {
      mailer.send(u.email, title, { title, body, link }).catch((e) => console.warn('[mail]', e.message));
    }
  }
}

async function classMemberIds(classId) {
  const rows = await db.query('SELECT student_id FROM class_members WHERE class_id = ?', [classId]);
  return rows.map((r) => r.student_id);
}

// Members of the quiz's class that have NOT submitted it yet.
async function pendingStudentIds(quizId, classId) {
  const rows = await db.query(
    `SELECT cm.student_id FROM class_members cm
     WHERE cm.class_id = ?
       AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.quiz_id = ? AND a.student_id = cm.student_id AND a.status = 'submitted')`,
    [classId, quizId]
  );
  return rows.map((r) => r.student_id);
}

async function submittedStudentIds(quizId) {
  const rows = await db.query(
    "SELECT DISTINCT student_id FROM attempts WHERE quiz_id = ? AND status = 'submitted'",
    [quizId]
  );
  return rows.map((r) => r.student_id);
}

module.exports = { setIO, notify, classMemberIds, pendingStudentIds, submittedStudentIds };
