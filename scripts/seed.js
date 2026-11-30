// Fills the database with demo accounts, a class and quizzes so you can try everything right away.
// Run: npm run seed
require('dotenv').config();
process.env.TZ = process.env.TZ || 'Asia/Dhaka';
const bcrypt = require('bcryptjs');
const db = require('../config/db');

const at = (min) => new Date(Date.now() + min * 60000);

async function user(name, email, password, role, extra = {}) {
  const found = await db.one('SELECT id FROM users WHERE email = ?', [email]);
  if (found) return found.id;
  const r = await db.query('INSERT INTO users SET ?', [{ name, email, password_hash: await bcrypt.hash(password, 10), role, ...extra }]);
  return r.insertId;
}

async function quiz(fields, questions) {
  const r = await db.query('INSERT INTO quizzes SET ?', [fields]);
  for (const [i, q] of questions.entries()) {
    const qr = await db.query('INSERT INTO questions SET ?', [{
      quiz_id: r.insertId, type: q.type, question_text: q.text, points: q.points || 1, order_index: i + 1,
      model_answer: q.model || null, explanation: q.why || null,
    }]);
    for (const [j, o] of (q.options || []).entries()) {
      await db.query('INSERT INTO question_options (question_id, option_text, is_correct, order_index) VALUES (?, ?, ?, ?)', [qr.insertId, o.replace(/^\*/, ''), o.startsWith('*') ? 1 : 0, j]);
    }
  }
  return r.insertId;
}

(async () => {
  await db.init();
  const teacher = await user('Rahim Uddin', 'teacher@quizora.app', 'teacher123', 'teacher', { department: 'Physics', institution: 'Demo College', bio: 'Physics teacher who loves pop quizzes ⚡' });
  const students = [];
  for (const [n, e, roll] of [['Abir Hasan', 'student@quizora.app', '2101'], ['Nusrat Jahan', 'nusrat@quizora.app', '2102'], ['Tanvir Ahmed', 'tanvir@quizora.app', '2103']]) {
    students.push(await user(n, e, 'student123', 'student', { roll_no: roll, institution: 'Demo College' }));
  }

  let cls = await db.one("SELECT id FROM classes WHERE join_code = 'DEMO42'");
  if (!cls) {
    const r = await db.query('INSERT INTO classes (teacher_id, name, subject, description, join_code, color) VALUES (?, ?, ?, ?, ?, ?)',
      [teacher, 'HSC Physics — Batch A', 'Physics', 'Weekly quizzes for exam preparation.', 'DEMO42', 'violet']);
    cls = { id: r.insertId };
    for (const s of students) await db.query('INSERT IGNORE INTO class_members (class_id, student_id) VALUES (?, ?)', [cls.id, s]);

    await quiz({
      class_id: cls.id, teacher_id: teacher, title: 'Chapter 3 — Motion', description: 'Answer all questions. No calculators needed.',
      time_limit_minutes: 15, start_time: at(-30), end_time: at(24 * 60), shuffle_options: 1, max_attempts: 2, negative_marking: 0.25,
      show_results: 'immediately', status: 'published', live_notified: 1,
    }, [
      { type: 'mcq', text: 'What is the SI unit of force?', options: ['Joule', '*Newton', 'Watt', 'Pascal'], why: '1 N = 1 kg·m/s².' },
      { type: 'mcq', text: 'A car travels 100 m in 5 s. What is its average speed?', options: ['10 m/s', '*20 m/s', '50 m/s', '500 m/s'], why: 'Speed = distance ÷ time = 100 ÷ 5.' },
      { type: 'truefalse', text: 'Velocity is a scalar quantity.', options: ['True', '*False'], why: 'Velocity has direction, so it is a vector.' },
      { type: 'multi', text: 'Which of these are vector quantities?', options: ['*Displacement', 'Speed', '*Acceleration', 'Mass'], points: 2 },
      { type: 'short', text: 'Name the law: "Every action has an equal and opposite reaction."', model: "Newton's third law|newtons third law|third law" },
      { type: 'short', text: 'In one sentence, explain why a passenger jerks forward when a bus suddenly stops.', points: 2 },
    ]);

    await quiz({
      class_id: cls.id, teacher_id: teacher, title: 'Chapter 4 — Work & Energy', description: 'Scheduled quiz. You will get reminders before it opens.',
      time_limit_minutes: 20, start_time: at(120), end_time: at(180), max_attempts: 1, show_results: 'after_deadline', status: 'published',
    }, [
      { type: 'mcq', text: 'The unit of work is…', options: ['*Joule', 'Newton', 'Watt'] },
      { type: 'mcq', text: 'Power is the rate of doing…', options: ['Force', '*Work', 'Motion'] },
    ]);

    await quiz({
      class_id: cls.id, teacher_id: teacher, title: 'Chapter 5 — Gravitation (draft)', status: 'draft',
    }, [{ type: 'mcq', text: 'Who formulated the law of universal gravitation?', options: ['Einstein', '*Newton', 'Galileo'] }]);

    await db.query('INSERT INTO announcements (class_id, teacher_id, title, body) VALUES (?, ?, ?, ?)',
      [cls.id, teacher, 'Welcome to the class! 🎉', 'Quizzes open on schedule — keep notifications on so you never miss one.']);
  }

  console.log('\n✅ Demo data ready\n');
  console.log('   Teacher  → teacher@quizora.app / teacher123');
  console.log('   Student  → student@quizora.app / student123   (also nusrat@ / tanvir@, same password)');
  console.log('   Class join code → DEMO42');
  console.log(`   Teacher code for new teacher sign-ups → ${process.env.TEACHER_CODE || 'TEACH-2026'}\n`);
  process.exit(0);
})().catch((e) => { console.error('Seed failed:', e.message); process.exit(1); });
