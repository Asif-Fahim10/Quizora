# ✨ Quizora

A modern quiz platform for **teachers** and **students**, built with **Node.js, Express and MySQL**.
It works in the browser on a laptop and installs on a phone like a real app (PWA).

---

## 🚀 Quick start (5 minutes)

**You need:** Node.js 18+ and MySQL (or XAMPP / MariaDB) running.

```bash
# 1. Install packages
npm install

# 2. Create your settings file
cp .env.example .env          # Windows: copy .env.example .env
#    then open .env and set DB_USER / DB_PASSWORD (XAMPP default: root / empty)

# 3. (Optional) add demo accounts, a class and quizzes
npm run seed

# 4. Start
npm run dev                    # auto-restarts on code changes
# or: npm start
```

Open **http://localhost:3000**. The database and all tables are created automatically.

| Demo login (after `npm run seed`) | Email | Password |
|---|---|---|
| Teacher | `teacher@quizora.app` | `teacher123` |
| Student | `student@quizora.app` | `student123` |

Class join code: **DEMO42**. Teacher sign-up code: the `TEACHER_CODE` value in `.env`, which is **TEACH-2026** by default.

### বাংলায় সংক্ষেপে
1. `npm install`
2. `.env.example` ফাইলটা কপি করে `.env` নাম দাও, তারপর MySQL-এর ইউজার আর পাসওয়ার্ড বসাও।
3. `npm run seed`. এতে ডেমো টিচার, স্টুডেন্ট আর কুইজ তৈরি হবে।
4. `npm run dev`, তারপর ব্রাউজারে **http://localhost:3000** খোলো।

---

## 📱 Use it on your phone

* **Same Wi-Fi:** find your laptop's IP (`ipconfig` / `ifconfig`, e.g. `192.168.0.105`) and open `http://192.168.0.105:3000` on the phone. Everything works in the mobile browser.
* **Install as an app:** browsers only allow installing from **HTTPS** (or `localhost`). Either
  * deploy it (Render / Railway / any VPS with MySQL), or
  * run a tunnel such as `npx cloudflared tunnel --url http://localhost:3000` or `ngrok http 3000`, then open the `https://…` link on the phone.

  Then use **Chrome menu → Install app** on Android, or **Safari → Share → Add to Home Screen** on iPhone. It opens full-screen with its own icon.

---

## 🎯 Features

### Roles
* **Teacher (also the admin).** Registration needs the secret **teacher code**, so students can't make themselves teachers.
* **Student.** Joins classes with a 6-character join code.

### Teacher
* **Dashboard:** live quizzes with submission progress, upcoming quizzes, recent submissions, average-score chart, and an admin overview (students, teachers, blocked, new this week).
* **Classes:** colour-coded, with a join code (copy or regenerate), add students by email, remove students, and **announcements** that notify the whole class.
* **Quizzes:**
  * **Schedule:** opening time, **deadline**, time limit, and optional late submissions.
  * **Question types:** multiple choice, multiple answers, true/false and short answer.
  * **Rules:** attempts, shuffled questions and options, **negative marking**, and pass mark.
  * **Result visibility:** instantly, after the deadline, or when you release them.
  * **Bulk import:** paste many questions at once (format shown on the page).
  * **Other actions:** reorder, edit (existing answers are re-graded automatically), duplicate, close/reopen.
* **Results:** class average, highest/lowest, pass rate, score distribution chart.
  * Tabs: **Submitted**, **Not submitted**, **Late**, and **Question analysis** (how many got each question right and which options were picked).
  * **Export to CSV**, which opens in Excel.
* **Grading queue:** grade short answers with quick 0 / ½ / Full buttons, give feedback, use **Save & next**, or override any score.
* **Users (admin):** search everyone, view profiles, **block/unblock**, **reset a student's password**, or delete an account.

### Student
* **Dashboard:** to-do quizzes, a **live countdown** to the next quiz, a progress chart, announcements and recent results.
* **Quiz screen:**
  * One question at a time, with a numbered **question palette** (answered / not answered / marked for review).
  * **Autosave** for every answer. Works through bad connections, and you can close the tab and resume.
  * **Timer** with 5-minute and 1-minute warnings, and **auto-submit** when time is up. The server also closes expired attempts even if the browser was closed.
  * Keyboard shortcuts: ← → to move between questions, A–H to pick an option.
* **Review:** correct and wrong answers, explanations and teacher feedback.
* **Results page** with a score trend, a **leaderboard** per class (podium for the top 3) and **badges** 🏅.

### Everyone
* **Profiles** with a cover banner, photo upload, stats, badges/charts and quiz history. Teachers can open any student's profile.
* **Notifications 🔔** appear live in the bell, with a pop-up toast and no refresh needed (Socket.IO). They are also emailed if SMTP is set up. You get one when:
  * a new quiz is published or a quiz goes live,
  * a quiz is **1 hour** and **10 minutes** from opening,
  * a **deadline is 1 hour away** (only students who haven't submitted are warned),
  * results are released, or a short answer you wrote has been graded,
  * a student submits a quiz or a short answer needs grading (sent to the teacher),
  * there's an announcement, or someone joins a class (sent to the teacher).
* **Schedule:** a timeline of all quizzes by day.
* **Light/dark mode**, a responsive layout (sidebar on laptop, bottom app bar on phone), and an installable PWA with an offline page.
* **Light anti-cheating:** each time a student leaves the quiz tab it is counted and shown to the teacher; copy/right-click are disabled during a quiz.
* **Password reset** with a 6-digit email code. Without email set up, the code is printed in the server console. A teacher can also reset a student's password.

---

## 🗂️ Project structure

```
server.js                 App entry: Express, sessions, Socket.IO, routes
config/db.js              MySQL pool + auto-created tables
middleware/auth.js        Loads the logged-in user, role guards, flash messages
routes/
  auth.js                 Login, register (teacher code), logout, forgot/reset password
  common.js               Profile, settings & avatar upload, notifications, schedule
  teacher.js              Dashboard, classes, quizzes, questions, import, results, CSV, grading, users
  student.js              Dashboard, classes, quizzes, take/autosave/submit, review, results, leaderboard
services/
  grading.js              Auto-grading, finalising attempts, timer deadlines
  notify.js               Notifications (DB + live Socket.IO + optional email)
  scheduler.js            Every-minute job: reminders, deadlines, results, auto-submit
  stats.js                Numbers for dashboards & profiles
  mailer.js               Nodemailer (optional)
utils/helpers.js          Dates, quiz state, badges, formatting
views/                    EJS templates (auth/, teacher/, student/, shared/, partials/)
public/
  css/app.css             The whole design system (colours at the top)
  js/app.js               Theme, toasts, notifications, charts, PWA install
  js/quiz.js              Quiz-taking screen
  manifest.json, sw.js    PWA files
scripts/seed.js           Demo data
```

### Database tables
`users`, `classes`, `class_members`, `quizzes`, `questions`, `question_options`, `attempts`, `answers`, `notifications`, `announcements` (+ `sessions`, created by the session store).

---

## 🎨 Customise

* **Colours:** edit the variables at the top of `public/css/app.css` (`--primary`, `--grad`, …).
* **App name:** `APP_NAME` in `.env` (also update `public/manifest.json` for the installed app name).
* **Teacher code:** `TEACHER_CODE` in `.env`.
* **Email:** fill in the `SMTP_*` values in `.env`. For Gmail, use an App Password.
* After changing CSS or JS, bump `VERSION` in `public/sw.js` so installed apps pick up the update.

## ℹ️ Notes
* Times use the `TZ` in `.env` (default `Asia/Dhaka`).
* Sessions are stored in MySQL, so you stay logged in across restarts. Cookies are `SameSite=Lax` and `HttpOnly`.
* When a quiz allows more than one attempt, the student's **best** attempt counts for averages and the leaderboard.
