/* Quizora — shared front-end behaviour (no framework). */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
  };

  var QZ = window.QZ = window.QZ || {};

  // ---------------------------------------------------------------- Toasts
  var TOAST_ICONS = { success: 'ri-check-line', error: 'ri-error-warning-line', info: 'ri-information-line', notify: 'ri-notification-3-line' };
  QZ.toast = function (type, title, body, link) {
    var box = $('#toasts');
    if (!box) return;
    var el = document.createElement('div');
    el.className = 'toast ' + type;
    el.innerHTML = '<span class="ti"><i class="' + (TOAST_ICONS[type] || TOAST_ICONS.notify) + '"></i></span>' +
      '<div class="grow"><div class="tt">' + esc(title) + '</div>' + (body ? '<div class="tb">' + esc(body) + '</div>' : '') + '</div>';
    var close = function () { el.classList.add('out'); setTimeout(function () { el.remove(); }, 300); };
    el.addEventListener('click', function () { if (link) location.href = link; else close(); });
    box.appendChild(el);
    setTimeout(close, type === 'error' ? 7000 : 5000);
  };

  // Server flash messages
  var flashEl = $('#flash-data');
  if (flashEl) {
    try {
      JSON.parse(flashEl.textContent || '[]').forEach(function (f) {
        QZ.toast(f.type === 'error' ? 'error' : f.type === 'success' ? 'success' : 'info', f.msg);
      });
    } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------- Theme
  function currentTheme() { return document.documentElement.getAttribute('data-theme') || 'light'; }
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    store.set('theme', t);
    $$('[data-theme-toggle] i').forEach(function (i) { i.className = t === 'dark' ? 'ri-sun-line' : 'ri-moon-clear-line'; });
    $$('#themePick input').forEach(function (r) { r.checked = r.value === t; });
    QZ.refreshCharts && QZ.refreshCharts();
  }
  applyTheme(currentTheme());
  $$('[data-theme-toggle]').forEach(function (b) {
    b.addEventListener('click', function () { applyTheme(currentTheme() === 'dark' ? 'light' : 'dark'); });
  });
  $$('#themePick input').forEach(function (r) { r.addEventListener('change', function () { applyTheme(r.value); }); });

  // ---------------------------------------------------------------- Sidebar drawer (mobile)
  $$('[data-open-nav]').forEach(function (b) { b.addEventListener('click', function () { document.body.classList.add('nav-open'); }); });
  $$('[data-close-nav]').forEach(function (b) { b.addEventListener('click', function () { document.body.classList.remove('nav-open'); }); });

  // ---------------------------------------------------------------- Dropdowns
  function closeDropdowns(except) {
    $$('.dropdown.open').forEach(function (d) { if (d !== except) d.classList.remove('open'); });
  }
  function bindDropdown(dd, toggleSel, onOpen) {
    var btn = $(toggleSel, dd);
    if (!btn) return;
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = !dd.classList.contains('open');
      closeDropdowns(dd);
      dd.classList.toggle('open', open);
      if (open && onOpen) onOpen();
    });
  }
  document.addEventListener('click', function (e) { if (!e.target.closest('.dropdown-panel')) closeDropdowns(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeDropdowns(); document.body.classList.remove('nav-open'); } });
  var userDd = $('#userDropdown');
  if (userDd) bindDropdown(userDd, '[data-user-toggle]');
  $$('[data-dropdown]').forEach(function (dd) { bindDropdown(dd, '[data-dropdown-toggle]'); });

  // ---------------------------------------------------------------- Notifications
  var N_ICONS = {
    quiz: ['ri-file-list-3-line', '#8b5cf6'], reminder: ['ri-alarm-line', '#3b82f6'], deadline: ['ri-alarm-warning-line', '#f59e0b'],
    result: ['ri-bar-chart-box-line', '#10b981'], submission: ['ri-inbox-archive-line', '#3b82f6'], grading: ['ri-quill-pen-line', '#f59e0b'],
    announcement: ['ri-megaphone-line', '#ec4899'], class: ['ri-team-line', '#14b8a6'], info: ['ri-information-line', '#8b5cf6'],
  };
  function timeAgo(d) {
    var s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
    if (s < 45) return 'just now';
    var m = Math.round(s / 60); if (m < 60) return m + ' min ago';
    var h = Math.round(m / 60); if (h < 24) return h + ' hr ago';
    var dd = Math.round(h / 24); return dd + ' day' + (dd > 1 ? 's' : '') + ' ago';
  }
  function setUnread(n) {
    $$('[data-unread-dot]').forEach(function (el) { el.textContent = n > 99 ? '99+' : n; el.classList.toggle('hidden', !n); });
    $$('[data-unread-count]').forEach(function (el) { el.textContent = n; el.classList.toggle('hidden', !n); });
  }
  function postJSON(url, body) {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json(); });
  }
  function loadNotifications() {
    var list = $('[data-notif-list]');
    if (!list) return;
    fetch('/api/notifications', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        setUnread(d.unread);
        if (!d.items.length) { list.innerHTML = '<div class="empty small"><div class="ei" style="width:60px;height:60px;font-size:1.6rem"><i class="ri-notification-off-line"></i></div>No notifications yet</div>'; return; }
        list.innerHTML = d.items.map(function (n) {
          var ic = N_ICONS[n.type] || N_ICONS.info;
          return '<a class="notif ' + (n.is_read ? '' : 'unread') + '" href="' + esc(n.link || '/notifications') + '" data-notif-id="' + n.id + '">' +
            '<span class="notif-icon" style="--tone:' + ic[1] + '"><i class="' + ic[0] + '"></i></span>' +
            '<span class="grow"><span class="nt" style="display:block">' + esc(n.title) + '</span>' +
            (n.body ? '<span class="nb" style="display:block">' + esc(n.body) + '</span>' : '') +
            '<span class="nw" style="display:block">' + timeAgo(n.created_at) + '</span></span></a>';
        }).join('');
      }).catch(function () { list.innerHTML = '<div class="empty small">Could not load notifications.</div>'; });
  }
  var notifDd = $('#notifDropdown');
  if (notifDd) bindDropdown(notifDd, '[data-notif-toggle]', loadNotifications);
  document.addEventListener('click', function (e) {
    var a = e.target.closest('[data-notif-id]');
    if (a && a.classList.contains('unread')) {
      navigator.sendBeacon ? navigator.sendBeacon('/api/notifications/' + a.getAttribute('data-notif-id') + '/read')
        : postJSON('/api/notifications/' + a.getAttribute('data-notif-id') + '/read');
    }
  });
  $$('[data-read-all]').forEach(function (b) {
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      postJSON('/api/notifications/read-all').then(function () { setUnread(0); $$('.notif.unread').forEach(function (n) { n.classList.remove('unread'); }); });
    });
  });

  // Live push over Socket.IO
  if (window.io && document.body.className.indexOf('role-') !== -1) {
    var socket = window.io({ transports: ['websocket', 'polling'] });
    socket.on('notification', function (n) {
      QZ.toast('notify', n.title, n.body, n.link);
      var dot = $('[data-unread-dot]');
      var cur = dot ? parseInt(dot.textContent, 10) || 0 : 0;
      setUnread(cur + 1);
      if (notifDd && notifDd.classList.contains('open')) loadNotifications();
      if (store.get('sysNotif') === '1' && 'Notification' in window && Notification.permission === 'granted' && document.hidden) {
        try {
          var sn = new Notification(n.title, { body: n.body || '', icon: '/icons/icon-192.png', tag: 'quizora-' + Date.now() });
          sn.onclick = function () { window.focus(); if (n.link) location.href = n.link; };
        } catch (e) { /* some mobile browsers need the service worker */ }
      }
    });
  }

  // System notification toggle (settings page)
  var pushToggle = $('#pushToggle');
  if (pushToggle) {
    pushToggle.checked = store.get('sysNotif') === '1' && 'Notification' in window && Notification.permission === 'granted';
    pushToggle.addEventListener('change', function () {
      if (!pushToggle.checked) { store.set('sysNotif', '0'); return; }
      if (!('Notification' in window)) { QZ.toast('error', 'This browser does not support notifications.'); pushToggle.checked = false; return; }
      Notification.requestPermission().then(function (p) {
        var ok = p === 'granted';
        pushToggle.checked = ok;
        store.set('sysNotif', ok ? '1' : '0');
        QZ.toast(ok ? 'success' : 'error', ok ? 'Desktop notifications on' : 'Permission was blocked in the browser');
      });
    });
  }

  // ---------------------------------------------------------------- Small helpers
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (e.defaultPrevented) return;
    var msg = f.getAttribute && f.getAttribute('data-confirm');
    if (msg && !window.confirm(msg)) { e.preventDefault(); return; }
    // Prevent double submits
    var btn = f.querySelector('button[type=submit], button:not([type])');
    if (btn && !f.hasAttribute('data-no-lock')) setTimeout(function () { btn.disabled = true; btn.classList.add('is-locked'); }, 0);
  });

  // Re-enable buttons when coming back via the browser's back button
  window.addEventListener('pageshow', function (e) { if (e.persisted) $$('button.is-locked').forEach(function (b) { b.disabled = false; b.classList.remove('is-locked'); }); });

  $$('[data-toggle-target]').forEach(function (b) {
    b.addEventListener('click', function () {
      var t = $(b.getAttribute('data-toggle-target'));
      if (!t) return;
      t.classList.toggle('hidden');
      if (!t.classList.contains('hidden')) { var i = t.querySelector('input, textarea'); if (i) i.focus(); }
    });
  });

  $$('[data-copy]').forEach(function (b) {
    b.addEventListener('click', function () {
      var text = b.getAttribute('data-copy');
      (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject())
        .then(function () { QZ.toast('success', 'Copied: ' + text); })
        .catch(function () { window.prompt('Copy this:', text); });
    });
  });

  $$('[data-reveal]').forEach(function (b) {
    b.addEventListener('click', function () {
      var i = document.getElementById(b.getAttribute('data-reveal'));
      var show = i.type === 'password';
      i.type = show ? 'text' : 'password';
      b.querySelector('i').className = show ? 'ri-eye-off-line' : 'ri-eye-line';
    });
  });

  $$('[data-set-input]').forEach(function (b) {
    b.addEventListener('click', function () {
      var scope = b.closest('form') || document;
      var input = scope.querySelector('[name="' + b.getAttribute('data-set-input') + '"]');
      if (input) { input.value = b.getAttribute('data-value'); input.dispatchEvent(new Event('input', { bubbles: true })); }
    });
  });

  // Avatar preview
  $$('[data-avatar-input]').forEach(function (inp) {
    inp.addEventListener('change', function () {
      var f = inp.files && inp.files[0];
      if (!f) return;
      if (f.size > 2 * 1024 * 1024) { QZ.toast('error', 'Image must be under 2 MB.'); inp.value = ''; return; }
      var av = $('#avatarPreview .avatar');
      if (av) av.innerHTML = '<img src="' + URL.createObjectURL(f) + '" alt="">';
    });
  });

  // ---------------------------------------------------------------- Countdowns
  function parts(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
  }
  function humanIn(ms) {
    var p = parts(ms);
    if (ms <= 0) return 'now';
    if (p.d) return 'in ' + p.d + 'd ' + p.h + 'h';
    if (p.h) return 'in ' + p.h + 'h ' + p.m + 'm';
    if (p.m) return 'in ' + p.m + 'm ' + p.s + 's';
    return 'in ' + p.s + 's';
  }
  var cds = $$('[data-countdown]');
  var cdt = $$('[data-countdown-text]');
  if (cds.length || cdt.length) {
    var tick = function () {
      var now = Date.now();
      cds.forEach(function (el) {
        var ms = new Date(el.getAttribute('data-countdown')).getTime() - now;
        var p = parts(ms);
        var set = function (k, v) { var x = el.querySelector('[data-' + k + ']'); if (x) x.textContent = String(v).padStart(2, '0'); };
        set('d', p.d); set('h', p.h); set('m', p.m); set('s', p.s);
        if (ms <= 0 && el.hasAttribute('data-reload-on-zero') && !el._reloaded) { el._reloaded = true; setTimeout(function () { location.reload(); }, 1200); }
      });
      cdt.forEach(function (el) {
        var ms = new Date(el.getAttribute('data-countdown-text')).getTime() - now;
        el.textContent = ms > 0 ? humanIn(ms) : 'now';
      });
    };
    tick();
    setInterval(tick, 1000);
  }

  // ---------------------------------------------------------------- Question builder
  $$('[data-qbuilder]').forEach(function (form) {
    var optsBox = $('[data-options]', form);
    function type() { var r = form.querySelector('input[name=type]:checked'); return r ? r.value : 'mcq'; }
    function sync() {
      var t = type();
      $$('[data-section]', form).forEach(function (s) {
        var key = s.getAttribute('data-section');
        var show = (key === 'choices' && (t === 'mcq' || t === 'multi')) || key === t;
        s.classList.toggle('hidden', !show);
      });
      $$('.mark input', form).forEach(function (i) { i.type = t === 'multi' ? 'checkbox' : 'radio'; });
      var w = $('[data-multi-word]', form); if (w) w.textContent = t === 'multi' ? 'answers' : 'answer';
      var qt = form.querySelector('[name=question_text]'); if (qt) qt.required = true;
    }
    function reindex() {
      $$('.opt-row', optsBox).forEach(function (row, i) {
        row.querySelector('.mark input').value = i;
        row.querySelector('input[type=text]').placeholder = 'Option ' + String.fromCharCode(65 + i);
      });
    }
    $$('input[name=type]', form).forEach(function (r) { r.addEventListener('change', sync); });
    form.addEventListener('click', function (e) {
      if (e.target.closest('[data-add-option]')) {
        var rows = $$('.opt-row', optsBox);
        if (rows.length >= 8) { QZ.toast('info', 'Up to 8 options.'); return; }
        var row = rows[rows.length - 1].cloneNode(true);
        row.querySelector('input[type=text]').value = '';
        row.querySelector('.mark input').checked = false;
        optsBox.appendChild(row);
        reindex();
        row.querySelector('input[type=text]').focus();
      }
      var rm = e.target.closest('[data-remove-option]');
      if (rm) {
        if ($$('.opt-row', optsBox).length <= 2) { QZ.toast('info', 'Keep at least two options.'); return; }
        rm.closest('.opt-row').remove();
        reindex();
      }
    });
    form.addEventListener('submit', function (e) {
      reindex();
      var t = type();
      if ((t === 'mcq' || t === 'multi')) {
        var filled = $$('.opt-row', optsBox).filter(function (r) { return r.querySelector('input[type=text]').value.trim(); });
        var marked = filled.some(function (r) { return r.querySelector('.mark input').checked; });
        if (filled.length < 2) { e.preventDefault(); QZ.toast('error', 'Add at least two options.'); return; }
        if (!marked) { e.preventDefault(); QZ.toast('error', 'Tick the correct answer.'); }
      }
    });
    sync();
  });

  // ---------------------------------------------------------------- Charts (Chart.js)
  var charts = [];
  function css(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
  function themeChart(chart) {
    var text = css('--muted'), grid = css('--border');
    var o = chart.options;
    o.color = text;
    Object.keys(o.scales || {}).forEach(function (k) {
      var s = o.scales[k];
      s.ticks = s.ticks || {}; s.ticks.color = text;
      s.grid = s.grid || {}; s.grid.color = grid;
      s.border = s.border || {}; s.border.display = false;
    });
    chart.update('none');
  }
  QZ.refreshCharts = function () { charts.forEach(themeChart); };
  QZ.chart = function (id, cfg) {
    var el = document.getElementById(id);
    if (!el || !window.Chart) return null;
    var ctx = el.getContext('2d');
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    Chart.defaults.font.weight = 600;
    var grad = ctx.createLinearGradient(0, 0, 0, el.parentElement.clientHeight || 260);
    grad.addColorStop(0, 'rgba(124,58,237,.45)');
    grad.addColorStop(1, 'rgba(59,130,246,.02)');
    var barGrad = ctx.createLinearGradient(0, 0, 0, el.parentElement.clientHeight || 260);
    barGrad.addColorStop(0, '#8b5cf6');
    barGrad.addColorStop(1, '#4f46e5');
    cfg.data.datasets.forEach(function (ds) {
      if (cfg.type === 'line') {
        ds.borderColor = ds.borderColor || '#7c3aed';
        ds.backgroundColor = ds.backgroundColor || grad;
        ds.pointBackgroundColor = ds.pointBackgroundColor || '#fff';
        ds.pointBorderColor = ds.pointBorderColor || '#7c3aed';
        ds.pointBorderWidth = 2;
        ds.borderWidth = 3;
      } else {
        ds.backgroundColor = ds.backgroundColor || barGrad;
      }
    });
    cfg.options = Object.assign({
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { padding: 10, cornerRadius: 10, displayColors: false } },
    }, cfg.options || {});
    cfg.options.plugins = Object.assign({ legend: { display: false } }, cfg.options.plugins || {});
    var c = new Chart(ctx, cfg);
    charts.push(c);
    themeChart(c);
    return c;
  };

  // ---------------------------------------------------------------- PWA
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); });
  }
  var deferredPrompt = null;
  var installBtns = $$('#installBtn, #installBtn2');
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    installBtns.forEach(function (b) { b.classList.remove('hidden'); });
  });
  installBtns.forEach(function (b) {
    b.addEventListener('click', function () {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      deferredPrompt.userChoice.finally(function () { deferredPrompt = null; installBtns.forEach(function (x) { x.classList.add('hidden'); }); });
    });
  });
  window.addEventListener('appinstalled', function () { QZ.toast('success', 'App installed 🎉', 'Open it from your home screen.'); });
})();
