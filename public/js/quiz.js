/* Quiz-taking screen: navigation, autosave, flags, timer, auto-submit, tab-switch tracking. */
(function () {
  'use strict';
  var form = document.getElementById('quizForm');
  if (!form) return;
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var toast = function (t, a, b) { if (window.QZ && QZ.toast) QZ.toast(t, a, b); };

  var attemptId = form.getAttribute('data-attempt');
  var deadline = form.getAttribute('data-deadline') ? new Date(form.getAttribute('data-deadline')).getTime() : null;
  var started = new Date(form.getAttribute('data-started')).getTime();
  var skew = Number(form.getAttribute('data-server-now')) - Date.now(); // server clock minus device clock
  var now = function () { return Date.now() + skew; };

  var sections = $$('.question', form);
  var paletteBtns = $$('#palette button');
  var saveState = document.getElementById('saveState');
  var current = 0;
  var submitting = false;

  // ------------------------------------------------------------ Navigation
  function show(i) {
    if (i < 0 || i >= sections.length) return;
    sections[current].classList.remove('active');
    current = i;
    sections[current].classList.add('active');
    paletteBtns.forEach(function (b, j) { b.classList.toggle('current', j === current); });
    var prev = form.querySelector('[data-prev]');
    var next = form.querySelector('[data-next]');
    prev.disabled = current === 0;
    var last = current === sections.length - 1;
    next.innerHTML = last ? '<i class="ri-check-double-line"></i> Finish' : 'Next <i class="ri-arrow-right-line"></i>';
    if (window.innerWidth < 960) window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  form.querySelector('[data-prev]').addEventListener('click', function () { show(current - 1); });
  form.querySelector('[data-next]').addEventListener('click', function () {
    if (current === sections.length - 1) document.getElementById('submitBtn').focus();
    if (current === sections.length - 1) { form.requestSubmit ? form.requestSubmit(document.getElementById('submitBtn')) : document.getElementById('submitBtn').click(); return; }
    show(current + 1);
  });
  paletteBtns.forEach(function (b) {
    b.addEventListener('click', function () {
      show(Number(b.getAttribute('data-goto')));
      document.getElementById('paletteCard').classList.remove('show');
    });
  });
  $$('[data-toggle-palette]').forEach(function (b) {
    b.addEventListener('click', function () { document.getElementById('paletteCard').classList.toggle('show'); });
  });

  // ------------------------------------------------------------ Answer state
  function answerOf(sec) {
    var type = sec.getAttribute('data-type');
    if (type === 'short') {
      var ta = sec.querySelector('textarea');
      return { selected: [], text: ta ? ta.value : '' };
    }
    return { selected: $$('input[data-answer]:checked', sec).map(function (i) { return Number(i.value); }), text: '' };
  }
  function isAnswered(sec) {
    var a = answerOf(sec);
    return a.selected.length > 0 || a.text.trim().length > 0;
  }
  function refresh() {
    var answered = 0;
    sections.forEach(function (sec, i) {
      var ok = isAnswered(sec);
      if (ok) answered++;
      var flagged = sec.getAttribute('data-flagged') === '1';
      paletteBtns[i].classList.toggle('answered', ok);
      paletteBtns[i].classList.toggle('flagged', flagged);
      var fb = sec.querySelector('[data-flag]');
      if (fb) {
        fb.classList.toggle('btn-primary', flagged);
        fb.querySelector('i').className = flagged ? 'ri-flag-fill' : 'ri-flag-line';
        fb.querySelector('span').textContent = flagged ? 'Marked for review' : 'Mark for review';
      }
    });
    document.getElementById('answeredCount').textContent = answered;
    document.getElementById('progressBar').style.width = (sections.length ? Math.round(answered / sections.length * 100) : 0) + '%';
    return answered;
  }

  // ------------------------------------------------------------ Autosave
  var pending = {};   // qid -> true while waiting to save
  var timers = {};
  var inFlight = 0;
  function setState(kind) {
    if (!saveState) return;
    var map = {
      saving: '<i class="ri-loader-4-line"></i> Saving…',
      saved: '<i class="ri-cloud-line" style="color:var(--success)"></i> All changes saved',
      offline: '<i class="ri-wifi-off-line" style="color:var(--danger)"></i> Offline — retrying…',
    };
    saveState.innerHTML = map[kind];
  }
  function save(sec, extra) {
    var qid = sec.getAttribute('data-qid');
    var a = answerOf(sec);
    var body = { question_id: Number(qid), selected: a.selected, text: a.text };
    if (extra && 'flagged' in extra) body.flagged = extra.flagged;
    pending[qid] = true;
    inFlight++;
    setState('saving');
    return fetch('/student/api/attempts/' + attemptId + '/answer', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (d) {
      inFlight--;
      delete pending[qid];
      if (d.submitted) { submitting = true; location.href = d.redirect; return; }
      if (!inFlight) setState('saved');
    }).catch(function () {
      inFlight--;
      setState('offline');
      clearTimeout(timers[qid]);
      timers[qid] = setTimeout(function () { save(sec, extra); }, 4000);
    });
  }
  sections.forEach(function (sec) {
    $$('input[data-answer]', sec).forEach(function (inp) {
      inp.addEventListener('change', function () { refresh(); save(sec); });
    });
    var ta = sec.querySelector('textarea[data-answer]');
    if (ta) {
      ta.addEventListener('input', function () {
        refresh();
        var qid = sec.getAttribute('data-qid');
        pending[qid] = true;
        clearTimeout(timers[qid]);
        timers[qid] = setTimeout(function () { save(sec); }, 800);
      });
    }
    var clr = sec.querySelector('[data-clear]');
    if (clr) clr.addEventListener('click', function () { $$('input[data-answer]', sec).forEach(function (i) { i.checked = false; }); refresh(); save(sec); });
    var fl = sec.querySelector('[data-flag]');
    if (fl) fl.addEventListener('click', function () {
      var on = sec.getAttribute('data-flagged') !== '1';
      sec.setAttribute('data-flagged', on ? '1' : '0');
      refresh();
      save(sec, { flagged: on });
    });
  });
  window.addEventListener('online', function () { toast('success', 'Back online', 'Your answers are syncing.'); });
  window.addEventListener('offline', function () { setState('offline'); toast('error', "You're offline", 'Keep going — answers will sync when you reconnect.'); });

  // ------------------------------------------------------------ Keyboard shortcuts
  document.addEventListener('keydown', function (e) {
    if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT' && e.target.type === 'text') return;
    if (e.key === 'ArrowRight') show(current + 1);
    else if (e.key === 'ArrowLeft') show(current - 1);
    else if (/^[a-hA-H]$/.test(e.key) && !e.ctrlKey && !e.metaKey) {
      var inputs = $$('input[data-answer]', sections[current]);
      var idx = e.key.toLowerCase().charCodeAt(0) - 97;
      if (sections[current].getAttribute('data-type') === 'truefalse') idx = e.key.toLowerCase() === 't' ? 0 : e.key.toLowerCase() === 'f' ? 1 : idx;
      if (inputs[idx]) { inputs[idx].checked = inputs[idx].type === 'checkbox' ? !inputs[idx].checked : true; inputs[idx].dispatchEvent(new Event('change')); }
    }
  });

  // ------------------------------------------------------------ Timer
  var timerEl = document.getElementById('timer');
  var timerVal = document.getElementById('timerValue');
  var warned5 = false, warned1 = false;
  function fmt(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    var p = function (n) { return String(n).padStart(2, '0'); };
    return (h ? h + ':' + p(m) : p(m)) + ':' + p(sec);
  }
  function autoSubmit() {
    if (submitting) return;
    submitting = true;
    form.querySelector('input[name=auto]').value = '1';
    toast('info', "⏰ Time's up!", 'Submitting your answers…');
    setTimeout(function () { HTMLFormElement.prototype.submit.call(form); }, 600);
  }
  function tickTimer() {
    if (deadline) {
      var left = deadline - now();
      timerVal.textContent = fmt(left);
      timerEl.classList.toggle('warn', left <= 5 * 60000 && left > 60000);
      timerEl.classList.toggle('danger', left <= 60000);
      if (!warned5 && left <= 5 * 60000 && left > 60000) { warned5 = true; toast('info', '5 minutes left', 'Check your flagged questions.'); }
      if (!warned1 && left <= 60000 && left > 0) { warned1 = true; toast('error', '1 minute left!', 'The quiz will submit automatically.'); }
      if (left <= 0) autoSubmit();
    } else {
      timerVal.textContent = fmt(now() - started);
    }
  }
  tickTimer();
  setInterval(tickTimer, 500);

  // ------------------------------------------------------------ Anti-cheat (light)
  var switches = 0;
  document.addEventListener('visibilitychange', function () {
    if (submitting) return;
    if (document.hidden) {
      var url = '/student/api/attempts/' + attemptId + '/tab-switch';
      if (navigator.sendBeacon) navigator.sendBeacon(url);
      else fetch(url, { method: 'POST', credentials: 'same-origin', keepalive: true });
      switches++;
    } else if (switches) {
      toast('error', 'You left the quiz tab', 'This is recorded and visible to your teacher (' + switches + '×).');
    }
  });
  ['copy', 'cut', 'paste', 'contextmenu'].forEach(function (ev) {
    form.addEventListener(ev, function (e) {
      if (ev === 'paste' && e.target.tagName === 'TEXTAREA') return; // allow typing tools on own answer
      e.preventDefault();
    });
  });

  window.addEventListener('beforeunload', function (e) {
    if (submitting) return;
    if (Object.keys(pending).length) { e.preventDefault(); e.returnValue = ''; }
  });

  // ------------------------------------------------------------ Submit
  form.addEventListener('submit', function (e) {
    if (submitting) return;
    var answered = refresh();
    var flagged = sections.filter(function (s) { return s.getAttribute('data-flagged') === '1'; }).length;
    var missing = sections.length - answered;
    var msg = 'Submit your quiz now?';
    if (missing) msg += '\n\n• ' + missing + ' question' + (missing > 1 ? 's are' : ' is') + ' unanswered';
    if (flagged) msg += '\n• ' + flagged + ' marked for review';
    msg += '\n\nYou cannot change your answers after submitting.';
    if (!window.confirm(msg)) { e.preventDefault(); return; }
    submitting = true;
  });

  refresh();
  show(0);
})();
