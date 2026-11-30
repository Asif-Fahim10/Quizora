require('dotenv').config();
process.env.TZ = process.env.TZ || 'Asia/Dhaka';

const path = require('path');
const http = require('http');
const express = require('express');
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);
const { Server } = require('socket.io');

const db = require('./config/db');
const helpers = require('./utils/helpers');
const { setIO } = require('./services/notify');
const scheduler = require('./services/scheduler');
const { loadUser, requireRole } = require('./middleware/auth');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = Number(process.env.PORT) || 3000;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', 1);

// Helpers available in every template
app.locals.h = helpers;
app.locals.appName = process.env.APP_NAME || 'Quizora';

app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(express.json({ limit: '1mb' }));

// Static files (service worker must never be cached, so updates roll out)
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, file) => {
    if (file.endsWith('sw.js')) res.setHeader('Cache-Control', 'no-cache');
  },
}));
app.use('/vendor/chart', express.static(path.join(__dirname, 'node_modules/chart.js/dist')));
app.use('/vendor/remixicon', express.static(path.join(__dirname, 'node_modules/remixicon/fonts')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

async function start() {
  await db.init();

  const store = new MySQLStore({
    host: db.cfg.host,
    port: db.cfg.port,
    user: db.cfg.user,
    password: db.cfg.password,
    database: db.cfg.database,
    createDatabaseTable: true,
  });

  if (!process.env.SESSION_SECRET) console.warn('⚠️  SESSION_SECRET is not set in .env — using an insecure default.');

  const sessionMiddleware = session({
    name: 'quizora.sid',
    secret: process.env.SESSION_SECRET || 'quizora-dev-secret',
    store,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', maxAge: 1000 * 60 * 60 * 24 * 14 },
  });
  app.use(sessionMiddleware);
  app.use(loadUser);

  // Live notifications: each logged-in socket joins its own room
  io.engine.use(sessionMiddleware);
  io.on('connection', (socket) => {
    const uid = socket.request.session?.userId;
    if (!uid) return socket.disconnect(true);
    socket.join(`user:${uid}`);
  });
  setIO(io);

  app.use(require('./routes/auth'));
  app.use(require('./routes/common'));
  app.use('/teacher', requireRole('teacher'), require('./routes/teacher'));
  app.use('/student', requireRole('student'), require('./routes/student'));

  app.use((req, res) => res.status(404).render('shared/error', {
    title: 'Page not found', code: 404, message: "The page you're looking for doesn't exist.",
  }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    if (req.path.startsWith('/api/') || req.xhr) return res.status(500).json({ error: 'Server error' });
    res.status(500).render('shared/error', {
      title: 'Something went wrong', code: 500, message: 'An unexpected error occurred. Please try again.',
    });
  });

  scheduler.start();
  server.listen(PORT, () => {
    console.log(`\n✨ ${app.locals.appName} is running → http://localhost:${PORT}`);
    console.log(`   Time zone: ${process.env.TZ} · Database: ${db.cfg.database}`);
    console.log(`   Teacher sign-up code: ${require('./routes/auth').TEACHER_CODE}  (change TEACHER_CODE in .env)\n`);
  });
}

start().catch((err) => {
  console.error('\n❌ Could not start the app:', err.message);
  if (err.code === 'ECONNREFUSED') console.error('   Is MySQL running? Check DB_HOST / DB_PORT in .env');
  if (err.code === 'ER_ACCESS_DENIED_ERROR') console.error('   Wrong DB_USER / DB_PASSWORD in .env');
  process.exit(1);
});
