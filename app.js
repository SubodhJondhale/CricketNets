/* Neo Cricket Club — net booking website logic. Talks to the Google Apps Script in apps-script/Code.gs. */
(function () {
  'use strict';

  var CONFIG = window.APP_CONFIG || {};
  var NETS = { L: 'Left Net', R: 'Right Net', B: 'Both Nets' };
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  // Contact Picker: works in Chrome on Android. iPhones (Safari) and computers don't offer it to websites.
  var CAN_PICK_CONTACT = !!(navigator.contacts && navigator.contacts.select);

  var S = {
    token: localStorage.getItem('nb_token') || '',
    user: null,
    settings: null,
    view: localStorage.getItem('nb_view') || 'day',
    date: '',
    months: {},     // 'YYYY-MM' -> { list, at }
    upcoming: null, // { list, at }
    booted: false,
    query: ''
  };

  /* ───────── small helpers ───────── */
  function $(s) { return document.querySelector(s); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parse(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(s, n) { var d = parse(s); d.setDate(d.getDate() + n); return ymd(d); }
  function today() { return ymd(new Date()); }
  function hourLabel(h) { var x = h % 24; return (x % 12 || 12) + (x < 12 ? ' AM' : ' PM'); }
  function timeRange(b) { return hourLabel(b.start) + ' – ' + hourLabel(b.end); }
  function longDate(s) { var d = parse(s); return DAYS[d.getDay()] + ', ' + d.getDate() + ' ' + MON[d.getMonth()] + ' ' + d.getFullYear(); }
  function weekStart(s) { var d = parse(s); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return ymd(d); }
  function money(n) { return '₹' + Number(n || 0).toLocaleString('en-IN'); }
  function netHours(b) { return (b.end - b.start) * (b.net === 'B' ? 2 : 1); }
  function nowHour() { var n = new Date(); return n.getHours() + n.getMinutes() / 60; }
  function isPastSlot(date, h) { var t = today(); return date < t || (date === t && h + 1 <= nowHour()); }
  function isNowSlot(date, h) { var n = nowHour(); return date === today() && n >= h && n < h + 1; }

  var toastTimer;
  function toast(msg, isErr) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast hidden'; }, isErr ? 4500 : 2500);
  }

  var busyCount = 0;
  function busy(on) {
    busyCount = Math.max(0, busyCount + (on ? 1 : -1));
    $('#bar').className = 'bar' + (busyCount ? ' on' : '');
    $('#refreshBtn').classList.toggle('spin', !!busyCount);
  }

  /* ───────── server calls ───────── */
  function api(action, params) {
    var body = Object.assign({ action: action, token: S.token }, params || {});
    busy(true);
    // Sent as text/plain so the browser makes a simple request that Apps Script accepts.
    return fetch(CONFIG.API_URL, { method: 'POST', body: JSON.stringify(body), redirect: 'follow' })
      .then(function (res) {
        return res.text().then(function (txt) {
          try { return JSON.parse(txt); } catch (e) {
            throw new Error('The server sent an unexpected reply. Check the Apps Script deployment (access must be "Anyone").');
          }
        });
      }, function () {
        throw new Error('No internet connection, or the server could not be reached.');
      })
      .then(function (j) {
        if (!j.ok) {
          if (j.code === 'AUTH') logout(true);
          throw new Error(j.error || 'Something went wrong.');
        }
        return j.data;
      })
      .finally(function () { busy(false); });
  }

  /* ───────── login / logout ───────── */
  function showLogin(msg) {
    $('#app').classList.add('hidden');
    $('#login').classList.remove('hidden');
    $('#loginError').textContent = msg || '';
  }

  function logout(expired) {
    S.token = ''; S.user = null; S.months = {}; S.upcoming = null; S.booted = false;
    localStorage.removeItem('nb_token');
    localStorage.removeItem('nb_data');
    closeModal(); closeMenu();
    showLogin(expired ? 'Your session ended. Please log in again.' : '');
  }

  $('#loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target, btn = f.querySelector('button');
    if (!CONFIG.API_URL) { $('#loginError').textContent = 'Setup needed: add the Apps Script URL in config.js.'; return; }
    btn.disabled = true; btn.textContent = 'Logging in…';
    $('#loginError').textContent = '';
    api('login', { username: f.username.value, password: f.password.value })
      .then(function (r) {
        S.token = r.token; S.user = r.user; S.settings = r.settings; S.booted = true;
        S.months = {}; S.upcoming = null;
        localStorage.setItem('nb_token', r.token);
        f.password.value = '';
        startApp();
      })
      .catch(function (err) { $('#loginError').textContent = err.message; })
      .finally(function () { btn.disabled = false; btn.textContent = 'Log in'; });
  });

  function showUser() {
    $('#menuUser').innerHTML = '<b>' + esc(S.user.name) + '</b><br><small>' +
      (S.user.role === 'super' ? 'Super Admin' : 'Admin') + ' · ' + esc(S.user.username) + '</small>';
    $('#superItems').classList.toggle('hidden', S.user.role !== 'super');
  }

  function startApp() {
    $('#login').classList.add('hidden');
    $('#app').classList.remove('hidden');
    showUser();
    if (!S.date) S.date = today();
    setView(S.view);
  }

  /* ───────── view switching & loading ───────── */
  function setView(v) {
    S.view = v;
    localStorage.setItem('nb_view', v);
    document.querySelectorAll('.tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.view === v); });
    load();
  }

  function range() {
    if (S.view === 'day') return [S.date, S.date];
    if (S.view === 'week') { var s = weekStart(S.date); return [s, addDays(s, 6)]; }
    if (S.view === 'month') {
      var d = parse(S.date);
      return [ymd(new Date(d.getFullYear(), d.getMonth(), 1)), ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0))];
    }
    return [today(), '9999-12-31'];
  }

  /* ───────── Data kept on the phone (for speed) ─────────
   * Each call to Google takes 1–3 seconds, so bookings are loaded a whole month at a time
   * (plus the next month) and kept here. Moving between days and weeks is then instant.
   * Anything older than a minute is refreshed quietly in the background.
   */
  var FRESH_MS = 60000;
  function monthKey(d) { return d.slice(0, 7); }
  function shiftMonth(k, n) { var d = new Date(+k.slice(0, 4), +k.slice(5, 7) - 1 + n, 1); return d.getFullYear() + '-' + pad(d.getMonth() + 1); }
  function monthEnd(k) { return ymd(new Date(+k.slice(0, 4), +k.slice(5, 7), 0)); }
  function monthsBetween(a, b) { var out = [], k = monthKey(a), z = monthKey(b); while (k <= z) { out.push(k); k = shiftMonth(k, 1); } return out; }
  function isFresh(entry) { return !!entry && Date.now() - entry.at < FRESH_MS; }
  function byTime(a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.start - b.start) || (a.net < b.net ? -1 : 1); }

  function saveLocal() {
    try {
      var keep = {}, now = monthKey(today());
      Object.keys(S.months).forEach(function (k) {
        if (k >= shiftMonth(now, -1) && k <= shiftMonth(now, 2)) keep[k] = { list: S.months[k].list, at: 0 };
      });
      localStorage.setItem('nb_data', JSON.stringify({
        user: S.user, settings: S.settings, months: keep,
        upcoming: S.upcoming ? { list: S.upcoming.list, at: 0 } : null
      }));
    } catch (e) { /* storage full or private mode: just skip */ }
  }

  function loadLocal() {
    try {
      var d = JSON.parse(localStorage.getItem('nb_data') || 'null');
      if (!d || !d.user || !d.settings) return false;
      S.user = d.user; S.settings = d.settings; S.months = d.months || {}; S.upcoming = d.upcoming || null;
      return true;
    } catch (e) { return false; }
  }

  // The first call after opening (or each refresh) also brings back who I am and the settings.
  function listCall(from, to) {
    if (S.booted) return api('list', { from: from, to: to });
    return api('boot', { from: from, to: to }).then(function (r) {
      S.booted = true; S.user = r.user; S.settings = r.settings;
      showUser();
      return r.bookings;
    }, function (err) {
      // An older Apps Script without 'boot' answers with one of these: fall back to two calls.
      if (!/Unknown action|Only the Super Admin/.test(err.message)) throw err;
      return api('me').then(function (r) {
        S.booted = true; S.user = r.user; S.settings = r.settings; showUser();
        return api('list', { from: from, to: to });
      });
    });
  }

  function fetchMonths(keys) {
    keys = monthsBetween(keys[0] + '-01', keys[keys.length - 1] + '-01');
    return listCall(keys[0] + '-01', monthEnd(keys[keys.length - 1])).then(function (list) {
      var at = Date.now();
      keys.forEach(function (k) { S.months[k] = { list: [], at: at }; });
      list.forEach(function (b) { var e = S.months[monthKey(b.date)]; if (e) e.list.push(b); });
      saveLocal();
    });
  }

  function cachedRange(from, to) {
    var out = [];
    monthsBetween(from, to).forEach(function (k) {
      (S.months[k] ? S.months[k].list : []).forEach(function (b) { if (b.date >= from && b.date <= to) out.push(b); });
    });
    return out.sort(byTime);
  }
  function haveRange(from, to) { return monthsBetween(from, to).every(function (k) { return !!S.months[k]; }); }
  function freshRange(from, to) { return monthsBetween(from, to).every(function (k) { return isFresh(S.months[k]); }); }

  // For the date-range calendar: use what's on the phone, fetch only what's missing or old.
  function getRange(from, to) {
    if (freshRange(from, to)) return Promise.resolve(cachedRange(from, to));
    return fetchMonths(monthsBetween(from, to)).then(function () { return cachedRange(from, to); });
  }

  function upcomingList() {
    var t = today();
    return S.upcoming.list.filter(function (b) { return b.date >= t; });
  }

  // After saving or cancelling, change the phone's copy at once instead of waiting for Google.
  function applyLocal(saved, removeIf) {
    var ids = {};
    saved.forEach(function (b) { ids[b.id] = 1; });
    var fix = function (e) {
      if (e) e.list = e.list.filter(function (x) { return !ids[x.id] && !(removeIf && removeIf(x)); });
    };
    Object.keys(S.months).forEach(function (k) { fix(S.months[k]); });
    fix(S.upcoming);
    saved.forEach(function (b) {
      var e = S.months[monthKey(b.date)];
      if (e) e.list.push(b);
      if (S.upcoming && b.date >= today()) S.upcoming.list.push(b);
    });
    Object.keys(S.months).forEach(function (k) { S.months[k].list.sort(byTime); });
    if (S.upcoming) S.upcoming.list.sort(byTime);
    saveLocal();
  }

  var loadSeq = 0;
  function load(silent, force) {
    var r = range(), seq = ++loadSeq, up = S.view === 'upcoming';
    renderDateBar();
    var has = up ? !!S.upcoming : haveRange(r[0], r[1]);
    if (has) render(up ? upcomingList() : cachedRange(r[0], r[1]));
    else if (!silent) $('#view').innerHTML = '<p class="empty">Loading…</p>';

    var fresh = up ? isFresh(S.upcoming) : freshRange(r[0], r[1]);
    if (fresh && !force) return Promise.resolve();

    var p = up
      ? listCall(today(), '9999-12-31').then(function (list) { S.upcoming = { list: list, at: Date.now() }; saveLocal(); })
      : fetchMonths(monthsBetween(r[0], r[1]).concat([shiftMonth(monthKey(r[1]), 1)])); // also the next month, ready for later
    return p.then(function () {
      if (seq === loadSeq) render(up ? upcomingList() : cachedRange(r[0], r[1]));
    }).catch(function (err) {
      if (!S.token) return;
      if (!silent) toast(err.message, true);
      if (seq === loadSeq && !has) {
        $('#view').innerHTML = '<p class="empty">Could not load bookings.<br><br><button class="btn" id="retry">Try again</button></p>';
        $('#retry').onclick = function () { load(false, true); };
      }
    });
  }

  // Refresh: ask Google again (also picks up new settings or a removed admin).
  function refreshAll() {
    S.booted = false;
    Object.keys(S.months).forEach(function (k) { S.months[k].at = 0; });
    if (S.upcoming) S.upcoming.at = 0;
    return load(true, true);
  }

  function renderDateBar() {
    var label, r = range(), bar = $('.datebar');
    bar.classList.toggle('nonav', S.view === 'upcoming');
    if (S.view === 'day') label = longDate(S.date) + (S.date === today() ? ' · Today' : '');
    else if (S.view === 'week') {
      var a = parse(r[0]), b = parse(r[1]);
      label = a.getDate() + (a.getMonth() !== b.getMonth() ? ' ' + MON[a.getMonth()] : '') + ' – ' + b.getDate() + ' ' + MON[b.getMonth()] + ' ' + b.getFullYear();
    } else if (S.view === 'month') { var m = parse(S.date); label = MONTHS[m.getMonth()] + ' ' + m.getFullYear(); }
    else label = 'All upcoming bookings';
    $('#dateLabel').textContent = label;
  }

  function step(dir) {
    if (S.view === 'day') S.date = addDays(S.date, dir);
    else if (S.view === 'week') S.date = addDays(S.date, 7 * dir);
    else if (S.view === 'month') { var d = parse(S.date); S.date = ymd(new Date(d.getFullYear(), d.getMonth() + dir, 1)); }
    load();
  }

  function goDay(date) { S.date = date; setView('day'); }

  function render(list) {
    if (S.view === 'day') renderDay(list);
    else if (S.view === 'week') renderWeek(list);
    else if (S.view === 'month') renderMonth(list);
    else renderUpcoming(list);
  }

  /* ───────── Day view ───────── */
  function renderDay(list) {
    var o = S.settings.openHour, c = S.settings.closeHour, total = (c - o) * 2;
    var booked = 0, paid = 0, pending = 0, occ = { L: {}, R: {} }, cells = '';

    list.forEach(function (b) {
      var s = Math.max(b.start, o), e = Math.min(b.end, c);
      if (s >= e) return;
      booked += (e - s) * (b.net === 'B' ? 2 : 1);
      if (b.paid === 'Paid') paid += b.amount; else pending += b.amount;
      for (var h = s; h < e; h++) {
        if (b.net !== 'R') occ.L[h] = 1;
        if (b.net !== 'L') occ.R[h] = 1;
      }
      var col = b.net === 'L' ? '2' : b.net === 'R' ? '3' : '2 / 4';
      var past = isPastSlot(b.date, e - 1);
      cells += '<button class="slot bk' + (b.net === 'B' ? ' both' : '') + (past ? ' past' : '') + '" data-id="' + esc(b.id) +
        '" style="grid-row:' + (s - o + 2) + ' / span ' + (e - s) + ';grid-column:' + col + '">' +
        '<b>' + (b.groupId ? '🔁 ' : '') + esc(b.name) + '</b>' +
        '<small>' + timeRange(b) + (b.net === 'B' ? ' · Both nets' : '') + '</small>' +
        '<small>' + (b.players ? b.players + ' players · ' : '') +
        (b.amount ? money(b.amount) + ' ' : '') + '<span class="' + (b.paid === 'Paid' ? '' : 'pend') + '">' + esc(b.paid) + '</span></small>' +
        '<small>by ' + esc(b.createdBy) + '</small></button>';
    });

    var times = '';
    for (var h = o; h < c; h++) {
      var row = h - o + 2;
      times += '<div class="tl' + (isNowSlot(S.date, h) ? ' now' : '') + '" style="grid-row:' + row + '">' + hourLabel(h) + '</div>';
      ['L', 'R'].forEach(function (n, i) {
        if (occ[n][h]) return;
        var past = isPastSlot(S.date, h);
        cells += '<button class="slot free' + (past ? ' past' : '') + (isNowSlot(S.date, h) ? ' now' : '') +
          '" data-net="' + n + '" data-h="' + h + '" style="grid-row:' + row + ';grid-column:' + (i + 2) + '">' +
          (past ? 'Free' : '+ Free') + '</button>';
      });
    }

    $('#view').innerHTML =
      '<div class="stats">' +
      '<div class="stat card"><b>' + booked + '</b><span>Booked</span></div>' +
      '<div class="stat card"><b>' + (total - booked) + '</b><span>Free</span></div>' +
      '<div class="stat card money"><b>' + money(paid) + '</b><span>Collected</span></div>' +
      '<div class="stat card pending"><b>' + money(pending) + '</b><span>Pending</span></div>' +
      '</div>' +
      '<div class="daygrid" style="grid-template-rows:auto repeat(' + (c - o) + ', minmax(60px, auto))">' +
      '<div class="gh"></div><div class="gh">⬅ Left Net</div><div class="gh">Right Net ➡</div>' +
      times + cells + '</div>';

    $('#view').querySelectorAll('.slot').forEach(function (el) {
      el.onclick = function () {
        if (el.dataset.id) openBooking(findBooking(el.dataset.id, list));
        else openForm({ date: S.date, net: el.dataset.net, start: +el.dataset.h, end: +el.dataset.h + 1 });
      };
    });

    // The day is long (4 AM – midnight): when today opens, jump to the current hour.
    // Only once per visit, so the one-minute auto-refresh never moves the page.
    if (S.date !== today()) S.scrolledFor = '';
    else if (S.scrolledFor !== S.date) {
      S.scrolledFor = S.date;
      var nowEl = $('#view .tl.now');
      if (nowEl) window.scrollTo({ top: Math.max(0, nowEl.getBoundingClientRect().top + window.scrollY - 100), behavior: 'smooth' });
    }
  }

  function findBooking(id, list) { return list.filter(function (b) { return b.id === id; })[0]; }

  /* ───────── Week view ───────── */
  function occupancy(list) {
    var map = {};
    list.forEach(function (b) {
      var d = map[b.date] = map[b.date] || { L: {}, R: {}, hours: 0 };
      d.hours += netHours(b);
      for (var h = b.start; h < b.end; h++) {
        if (b.net !== 'R') d.L[h] = 1;
        if (b.net !== 'L') d.R[h] = 1;
      }
    });
    return map;
  }

  function renderWeek(list) {
    var o = S.settings.openHour, c = S.settings.closeHour, start = weekStart(S.date), t = today();
    var days = [], i, j, h;
    for (i = 0; i < 7; i++) days.push(addDays(start, i));
    // Columns: time | for each day: Left, Right, small gap
    var cols = '34px';
    for (i = 0; i < 7; i++) cols += ' minmax(0,1fr) minmax(0,1fr)' + (i < 6 ? ' 5px' : '');
    var colOf = function (dayIdx, net) { return 2 + dayIdx * 3 + (net === 'R' ? 1 : 0); };
    var HEAD = 2; // rows 1-2 are the day and L/R headers
    // Net name inside each box: a letter on phones, the full word on wider screens.
    var netTag = function (n) {
      var short = n === 'B' ? 'L+R' : n, full = n === 'B' ? 'Both' : n === 'L' ? 'Left' : 'Right';
      return '<span class="s">' + short + '</span><span class="f">' + full + '</span>';
    };

    var html = '<div class="wk-legend">' +
      '<span><b class="lr-key">L</b> Left net</span><span><b class="lr-key">R</b> Right net</span>' +
      '<span><i class="k bk"></i>Booked</span><span><i class="k both"></i>Both nets</span>' +
      '<span><i class="k free"></i>Free</span><span><i class="k past"></i>Past</span></div>' +
      '<div class="wk" style="grid-template-columns:' + cols + ';grid-template-rows:36px 18px repeat(' + (c - o) + ', 28px)">';

    days.forEach(function (d, k) {
      var dd = parse(d), col = colOf(k, 'L');
      html += '<button class="wk-day' + (d === t ? ' today' : '') + (d < t ? ' old' : '') + '" data-date="' + d +
        '" style="grid-column:' + col + ' / span 2">' + DAYS[dd.getDay()] + '<b>' + dd.getDate() + '</b></button>' +
        '<span class="wk-lr" style="grid-row:2;grid-column:' + col + '">L</span>' +
        '<span class="wk-lr" style="grid-row:2;grid-column:' + (col + 1) + '">R</span>';
    });

    var occ = {};
    list.forEach(function (b) {
      var k = days.indexOf(b.date), s = Math.max(b.start, o), e = Math.min(b.end, c);
      if (k < 0 || s >= e) return;
      for (h = s; h < e; h++) {
        if (b.net !== 'R') occ[b.date + 'L' + h] = 1;
        if (b.net !== 'L') occ[b.date + 'R' + h] = 1;
      }
      var colStart = colOf(k, b.net === 'R' ? 'R' : 'L');
      var words = b.name.trim().split(/\s+/);
      var label = b.net !== 'B' ? b.name.trim().charAt(0) : // one net: first letter; both nets: initials (e.g. YSA)
        words.length > 1 ? words.slice(0, 3).map(function (w) { return w.charAt(0); }).join('') : b.name.trim().slice(0, 3);
      html += '<button class="wk-bk' + (b.net === 'B' ? ' both' : '') + (isPastSlot(b.date, e - 1) ? ' past' : '') +
        '" data-id="' + esc(b.id) + '" title="' + esc(b.name + ' · ' + NETS[b.net] + ' · ' + timeRange(b)) + '"' +
        ' style="grid-row:' + (s - o + HEAD + 1) + ' / span ' + (e - s) + ';grid-column:' + colStart + ' / span ' + (b.net === 'B' ? 2 : 1) + '">' +
        '<small class="wk-net">' + netTag(b.net) + '</small>' + esc(label.toUpperCase()) + '</button>';
    });

    for (h = o; h < c; h++) {
      var row = h - o + HEAD + 1;
      html += '<div class="tl" style="grid-row:' + row + '">' + hourLabel(h).replace(' ', '') + '</div>';
      for (j = 0; j < 7; j++) {
        ['L', 'R'].forEach(function (n) {
          if (occ[days[j] + n + h]) return;
          html += '<button class="wk-free' + (isPastSlot(days[j], h) ? ' past' : '') + '" data-date="' + days[j] +
            '" aria-label="' + NETS[n] + ' ' + days[j] + ' ' + hourLabel(h) + ' free" style="grid-row:' + row +
            ';grid-column:' + colOf(j, n) + '">' + netTag(n) + '</button>';
        });
      }
    }
    html += '</div><p class="wk-help">Tap a coloured block to see the booking. Tap a day or an empty box to open that day.</p>';

    $('#view').innerHTML = html;
    $('#view').querySelectorAll('[data-date]').forEach(function (el) { el.onclick = function () { goDay(el.dataset.date); }; });
    $('#view').querySelectorAll('.wk-bk').forEach(function (el) { el.onclick = function () { openBooking(findBooking(el.dataset.id, list)); }; });
  }

  /* ───────── Month view ───────── */
  function renderMonth(list) {
    var d = parse(S.date), y = d.getFullYear(), m = d.getMonth(), t = today();
    var total = (S.settings.closeHour - S.settings.openHour) * 2, occ = occupancy(list);
    var first = new Date(y, m, 1), days = new Date(y, m + 1, 0).getDate(), lead = (first.getDay() + 6) % 7;
    var html = '<div class="monthgrid">';
    ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].forEach(function (n) { html += '<div class="mh">' + n + '</div>'; });
    for (var i = 0; i < lead; i++) html += '<div></div>';
    for (var day = 1; day <= days; day++) {
      var ds = ymd(new Date(y, m, day)), hrs = (occ[ds] || { hours: 0 }).hours, pct = Math.min(100, Math.round(hrs / total * 100));
      html += '<button class="mcell card' + (ds === t ? ' today' : '') + (ds < t ? ' past' : '') + (hrs >= total ? ' full' : '') +
        '" data-date="' + ds + '"><b>' + day + '</b><small>' + (hrs ? hrs + '/' + total : '–') + '</small>' +
        '<span class="meter"><span style="width:' + pct + '%"></span></span></button>';
    }
    var paid = 0, pending = 0;
    list.forEach(function (b) { if (b.paid === 'Paid') paid += b.amount; else pending += b.amount; });
    html += '</div><div class="month-sum">' +
      '<div class="stat card"><b>' + list.length + '</b><span>Bookings</span></div>' +
      '<div class="stat card money"><b>' + money(paid) + '</b><span>Collected</span></div>' +
      '<div class="stat card pending"><b>' + money(pending) + '</b><span>Pending</span></div></div>' +
      '<div class="legend"><span>Numbers = booked net-hours out of ' + total + '</span><span>Tap a day to open it</span></div>';
    $('#view').innerHTML = html;
    $('#view').querySelectorAll('[data-date]').forEach(function (el) { el.onclick = function () { goDay(el.dataset.date); }; });
  }

  /* ───────── Upcoming list ───────── */
  function renderUpcoming(list) {
    if (!$('#ulist')) {
      $('#view').innerHTML = '<input id="q" class="search" type="search" placeholder="Search name or phone" value="' + esc(S.query) + '">' +
        '<div id="ulist"></div>';
      $('#q').oninput = function () { S.query = this.value; drawList(list); };
    }
    $('#q').oninput = function () { S.query = this.value; drawList(list); };
    drawList(list);
  }

  function drawList(list) {
    var q = S.query.trim().toLowerCase(), now = nowHour(), t = today();
    var items = list.filter(function (b) {
      if (b.date === t && b.end <= now) return false;
      return !q || b.name.toLowerCase().indexOf(q) >= 0 || b.phone.indexOf(q) >= 0;
    });
    if (!items.length) { $('#ulist').innerHTML = '<p class="empty">' + (q ? 'No matching bookings.' : 'No upcoming bookings.') + '</p>'; return; }
    var html = '', last = '';
    items.forEach(function (b) {
      if (b.date !== last) { last = b.date; html += '<div class="group-h">' + longDate(b.date) + (b.date === t ? ' · Today' : '') + '</div>'; }
      html += '<button class="item card" data-id="' + esc(b.id) + '"><span class="time">' + timeRange(b).replace(/ /g, ' ') + '</span>' +
        '<span class="who"><b>' + (b.groupId ? '🔁 ' : '') + esc(b.name) + '</b><small>' + esc(b.phone) + (b.players ? ' · ' + b.players + ' players' : '') + '</small></span>' +
        '<span class="tag ' + b.net + '">' + (b.net === 'B' ? 'Both' : b.net === 'L' ? 'Left' : 'Right') + '</span></button>';
    });
    $('#ulist').innerHTML = html;
    $('#ulist').querySelectorAll('.item').forEach(function (el) { el.onclick = function () { openBooking(findBooking(el.dataset.id, list)); }; });
  }

  /* ───────── Modal ───────── */
  function openModal(html) {
    $('#modalBody').innerHTML = html;
    $('#modal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    var x = $('#modalBody .close-x');
    if (x) x.onclick = closeModal;
  }
  function closeModal() { $('#modal').classList.add('hidden'); document.body.style.overflow = ''; }
  $('#modal').addEventListener('click', function (e) { if (e.target.id === 'modal') closeModal(); });
  function head(title) { return '<div class="sheet-head"><h2>' + esc(title) + '</h2><button class="close-x" aria-label="Close">✕</button></div>'; }

  /* ───────── Booking details ───────── */
  var MAX_RANGE_DAYS = 180;

  function waUrl(phone, lines) {
    var p = String(phone || '').replace(/\D/g, ''), cc = S.settings.countryCode || '91';
    if (p.length === 11 && p.charAt(0) === '0') p = p.slice(1);
    if (p.length === 10) p = cc + p;
    return 'https://wa.me/' + p + '?text=' + encodeURIComponent(lines.join('\n'));
  }

  function waLink(b) {
    var lines = ['Hello ' + b.name + ',', 'Your net booking at Neo Cricket Club is confirmed ✅', '',
      '🏏 ' + NETS[b.net], '📅 ' + longDate(b.date), '⏰ ' + timeRange(b)];
    if (b.players) lines.push('👥 ' + b.players + ' players');
    if (b.amount) lines.push('💰 ' + money(b.amount) + ' (' + b.paid + ')');
    lines.push('', 'Thank you!');
    return waUrl(b.phone, lines);
  }

  // ['2026-12-15', '2026-12-16', '2027-01-02'] → ['Dec 2026: 15, 16', 'Jan 2027: 2']
  function compactDates(dates) {
    var groups = [], last = '';
    dates.forEach(function (d) {
      if (d.slice(0, 7) !== last) {
        last = d.slice(0, 7);
        var p = parse(d);
        groups.push({ label: MON[p.getMonth()] + ' ' + p.getFullYear(), days: [] });
      }
      groups[groups.length - 1].days.push(+d.slice(8));
    });
    return groups.map(function (g) { return g.label + ': ' + g.days.join(', '); });
  }

  function waSeriesLink(list) {
    var b = list[0], n = list.length;
    var lines = ['Hello ' + b.name + ',', 'Your net bookings at Neo Cricket Club are confirmed ✅', '',
      '🏏 ' + NETS[b.net], '⏰ ' + timeRange(b), '📅 ' + n + ' days:']
      .concat(compactDates(list.map(function (x) { return x.date; })));
    if (b.players) lines.push('👥 ' + b.players + ' players');
    if (b.amount) lines.push('💰 ' + money(b.amount) + ' per day × ' + n + ' = ' + money(b.amount * n) + ' (' + b.paid + ')');
    lines.push('', 'Thank you!');
    return waUrl(b.phone, lines);
  }

  // WhatsApp needs a phone number: without one, show a grey button that explains why.
  function waButton(phone, makeLink) {
    if (phone) return '<a class="btn wa" target="_blank" rel="noopener" href="' + esc(makeLink()) + '">WhatsApp</a>';
    return '<button type="button" class="btn nowa" id="noWa">WhatsApp ✕</button>';
  }
  function wireNoWa() {
    var x = $('#noWa');
    if (x) x.onclick = function () { toast('No phone number on this booking, so WhatsApp can’t be sent. Tap Edit to add one.', true); };
  }

  // Asks a question in a popup. Resolves true (first button) or false.
  function askBox(title, text, okLabel, cancelLabel) {
    return new Promise(function (resolve) {
      var box = document.createElement('div');
      box.className = 'overlay ask';
      box.innerHTML = '<div class="ask-card card" role="alertdialog" aria-modal="true"><h3>' + esc(title) + '</h3><p>' + esc(text) + '</p>' +
        '<div class="actions"><button class="btn" data-a="0">' + esc(cancelLabel) + '</button>' +
        '<button class="btn primary" data-a="1">' + esc(okLabel) + '</button></div></div>';
      document.body.appendChild(box);
      box.onclick = function (e) {
        var a = e.target.closest('[data-a]');
        if (!a && e.target !== box) return;
        box.remove();
        resolve(!!a && a.dataset.a === '1');
      };
    });
  }

  function detailRow(k, v) { return '<div><dt>' + k + '</dt><dd>' + v + '</dd></div>'; }

  function openBooking(b, justSaved) {
    if (!b) return;
    openModal(head(b.name) +
      (justSaved ? '<div class="success">✅ Booking saved.' + (b.phone ? ' Send the customer a WhatsApp confirmation:' : '') + '</div>' : '') +
      '<dl class="detail">' +
      detailRow('Date', longDate(b.date)) +
      detailRow('Net', NETS[b.net]) +
      detailRow('Time', timeRange(b) + ' (' + (b.end - b.start) + ' hr' + (b.end - b.start > 1 ? 's' : '') + ')') +
      detailRow('Phone', b.phone ? '<a href="tel:' + esc(b.phone) + '">' + esc(b.phone) + '</a>' : '<span class="muted">Not given</span>') +
      (b.players ? detailRow('Players', b.players) : '') +
      detailRow('Amount', (b.amount ? money(b.amount) + ' · ' : '') + '<span class="tag ' + (b.paid === 'Paid' ? 'paid' : 'pend') + '">' + esc(b.paid) + '</span>') +
      (b.groupId ? detailRow('Repeat', '🔁 Part of a date-range booking') : '') +
      (b.notes ? detailRow('Notes', esc(b.notes)) : '') +
      '</dl>' +
      '<p class="audit">Booked by <b>' + esc(b.createdBy) + '</b> on ' + esc(b.createdAt) +
      (b.updatedBy ? '<br>Last edited by <b>' + esc(b.updatedBy) + '</b> on ' + esc(b.updatedAt) : '') + '</p>' +
      '<div class="actions" id="bkActions">' +
      waButton(b.phone, function () { return waLink(b); }) +
      '<button class="btn" id="editBk">✏️ Edit</button>' +
      '<button class="btn danger" id="cancelBk">Cancel booking</button></div>');
    $('#editBk').onclick = function () { openForm(b); };
    wireNoWa();

    function doCancel(series, btn) {
      btn.disabled = true;
      api('cancel', { id: b.id, series: series })
        .then(function (r) {
          toast(r && r.removed > 1 ? r.removed + ' bookings cancelled' : 'Booking cancelled');
          applyLocal([], series ? function (x) { return x.groupId === b.groupId && x.date >= b.date; } : function (x) { return x.id === b.id; });
          closeModal(); load(true);
        })
        .catch(function (e) { toast(e.message, true); btn.disabled = false; });
    }

    $('#cancelBk').onclick = function () {
      if (!b.groupId) {
        if (confirm('Cancel ' + b.name + '’s booking (' + NETS[b.net] + ', ' + timeRange(b) + ')?')) doCancel(false, this);
        return;
      }
      // Date-range booking: ask which days.
      $('#bkActions').innerHTML = '<p class="muted" style="width:100%;margin:0">Cancel which days?</p>' +
        '<button class="btn danger" id="cOne">Only ' + esc(longDate(b.date)) + '</button>' +
        '<button class="btn danger" id="cAll">This day and all later days</button>' +
        '<button class="btn" id="cBack">Keep booking</button>';
      $('#cOne').onclick = function () { doCancel(false, this); };
      $('#cAll').onclick = function () { doCancel(true, this); };
      $('#cBack').onclick = function () { openBooking(b); };
    };
  }

  function openSeriesSaved(list) {
    var b = list[0], n = list.length;
    openModal(head(b.name) +
      '<div class="success">✅ ' + n + ' booking' + (n > 1 ? 's' : '') + ' saved.' + (b.phone ? ' Send the customer a WhatsApp confirmation:' : '') + '</div>' +
      '<dl class="detail">' +
      detailRow('Net', NETS[b.net]) +
      detailRow('Time', timeRange(b)) +
      detailRow('Days', n + '<br><span class="muted" style="font-weight:400">' + compactDates(list.map(function (x) { return x.date; })).map(esc).join('<br>') + '</span>') +
      detailRow('Phone', b.phone ? esc(b.phone) : '<span class="muted">Not given</span>') +
      (b.amount ? detailRow('Amount', money(b.amount) + ' per day<br>Total ' + money(b.amount * n) + ' · <span class="tag ' + (b.paid === 'Paid' ? 'paid' : 'pend') + '">' + esc(b.paid) + '</span>') : '') +
      '</dl>' +
      '<div class="actions">' + waButton(b.phone, function () { return waSeriesLink(list); }) +
      '<button class="btn" id="doneBk">Done</button></div>');
    $('#doneBk').onclick = closeModal;
    wireNoWa();
  }

  /* ───────── Booking form ───────── */
  function hourOptions(from, to, sel) {
    var h = '', i;
    for (i = from; i <= to; i++) h += '<option value="' + i + '"' + (i === sel ? ' selected' : '') + '>' + hourLabel(i) + '</option>';
    return h;
  }

  function openForm(b) {
    var o = S.settings.openHour, c = S.settings.closeHour, editing = !!b.id;
    var start = Math.min(Math.max(b.start != null ? b.start : o, o), c - 1);
    var end = Math.min(Math.max(b.end != null ? b.end : start + 1, start + 1), c);
    var net = b.net || 'L';
    var day0 = b.date || S.date || today();
    var rangeFrom = day0 < today() ? today() : day0;
    var radios = function (name, opts, val) {
      return '<div class="seg">' + opts.map(function (x) {
        return '<label><input type="radio" name="' + name + '" value="' + x[0] + '"' + (x[0] === val ? ' checked' : '') + '><span>' + x[1] + '</span></label>';
      }).join('') + '</div>';
    };
    openModal(head(editing ? 'Edit booking' : 'New booking') +
      '<form id="bf" novalidate>' +
      (editing ? '' : '<label>Book for' + radios('mode', [['one', 'One day'], ['range', 'Date range']], 'one') + '</label>') +
      '<div id="oneBox"><label>Date<input type="date" name="date" value="' + esc(day0) + '" required></label></div>' +
      '<div id="rangeBox" class="hidden">' +
      '<div class="row2"><label>From<input type="date" name="from" value="' + esc(rangeFrom) + '" min="' + today() + '"></label>' +
      '<label>To<input type="date" name="to" value="' + esc(addDays(rangeFrom, 6)) + '" min="' + today() + '"></label></div>' +
      '<p class="rcal-help">Tap a day to remove it (tap again to add it back). Tap a weekday name to remove all of those days.</p>' +
      '<div id="rangeCal" class="rcal"></div></div>' +
      '<label>Net' + radios('net', [['L', 'Left'], ['R', 'Right'], ['B', 'Both']], net) + '</label>' +
      '<div class="row2"><label>From<select name="start">' + hourOptions(o, c - 1, start) + '</select></label>' +
      '<label>To<select name="end">' + hourOptions(start + 1, c, end) + '</select></label></div>' +
      '<label>Customer name<input name="name" value="' + esc(b.name) + '" autocomplete="off" required></label>' +
      '<label>Phone <span class="opt">(optional, needed for WhatsApp)</span><span class="phone-row">' +
      '<input name="phone" type="tel" inputmode="tel" autocomplete="tel" value="' + esc(b.phone) + '">' +
      (CAN_PICK_CONTACT ? '<button type="button" class="btn contact-btn" id="pickContact">📇 Contacts</button>' : '') +
      '</span></label><div id="phoneChoices" class="phone-choices hidden"></div>' +
      '<div class="row2"><label>Players <span class="opt">(optional)</span><input name="players" type="number" inputmode="numeric" min="0" value="' + esc(b.players || '') + '"></label>' +
      '<label><span id="amtLabel">Amount (₹)</span><input name="amount" type="number" inputmode="decimal" min="0" value="' + esc(b.amount || '') + '"></label></div>' +
      '<label>Payment' + radios('paid', [['Pending', 'Pending'], ['Paid', 'Paid']], b.paid || 'Pending') + '</label>' +
      '<label>Notes<textarea name="notes" rows="2">' + esc(b.notes) + '</textarea></label>' +
      '<p id="formError" class="error"></p>' +
      '<button class="btn primary wide" type="submit">' + (editing ? 'Save changes' : 'Book') + '</button>' +
      '</form>');

    var f = $('#bf'), amountTouched = editing && !!b.amount;
    var R = { removed: {}, booked: {}, list: null, key: '', seq: 0 }; // date-range state

    function isRange() { return !editing && f.mode && f.mode.value === 'range'; }

    function autoAmount() {
      if (!amountTouched && S.settings.rate) {
        var hrs = +f.end.value - +f.start.value, nets = f.net.value === 'B' ? 2 : 1;
        f.amount.value = hrs > 0 ? S.settings.rate * hrs * nets : '';
      }
      if (isRange()) drawCal();
    }

    /* Date range calendar */
    function rangeDates() {
      var a = f.from.value, z = f.to.value, out = [];
      if (!a || !z || z < a) return out;
      for (var d = a; d <= z && out.length <= MAX_RANGE_DAYS; d = addDays(d, 1)) out.push(d);
      return out;
    }

    function selectable(d) { return d >= today() && !R.booked[d]; }
    function selectedDates() { return rangeDates().filter(function (d) { return selectable(d) && !R.removed[d]; }); }

    function markBooked() {
      R.booked = {};
      if (!R.list) return;
      var n = f.net.value, s = +f.start.value, e = +f.end.value;
      R.list.forEach(function (x) {
        var netClash = n === 'B' || x.net === 'B' || n === x.net;
        if (netClash && s < x.end && x.start < e) R.booked[x.date] = x.name;
      });
    }

    function loadRange() {
      var dates = rangeDates();
      if (!dates.length || dates.length > MAX_RANGE_DAYS) { R.list = null; R.key = ''; return drawCal(); }
      var key = dates[0] + '|' + dates[dates.length - 1];
      if (key === R.key && R.list) return drawCal();
      R.key = key; R.list = null; drawCal();
      var seq = ++R.seq;
      getRange(dates[0], dates[dates.length - 1])
        .then(function (list) { if (seq === R.seq) { R.list = list; drawCal(); } })
        .catch(function (e) { if (seq === R.seq) $('#rangeCal').innerHTML = '<p class="error">' + esc(e.message) + '</p>'; });
    }

    function drawCal() {
      var box = $('#rangeCal'), dates = rangeDates();
      if (!f.from.value || !f.to.value) { box.innerHTML = '<p class="muted">Pick the From and To dates.</p>'; return; }
      if (!dates.length) { box.innerHTML = '<p class="error">“To” must be on or after “From”.</p>'; return; }
      if (dates.length > MAX_RANGE_DAYS) { box.innerHTML = '<p class="error">Pick at most ' + MAX_RANGE_DAYS + ' days.</p>'; return; }
      markBooked();
      var inRange = {}, html = '';
      dates.forEach(function (d) { inRange[d] = 1; });
      var first = parse(dates[0]), last = parse(dates[dates.length - 1]);
      for (var m = new Date(first.getFullYear(), first.getMonth(), 1); m <= last; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) {
        var days = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate(), lead = (m.getDay() + 6) % 7;
        html += '<div class="rcal-m">' + MONTHS[m.getMonth()] + ' ' + m.getFullYear() + '</div><div class="rcal-g">';
        ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].forEach(function (n, i) {
          html += '<button type="button" class="wd" data-wd="' + ((i + 1) % 7) + '">' + n + '</button>';
        });
        for (var i = 0; i < lead; i++) html += '<span></span>';
        for (var day = 1; day <= days; day++) {
          var ds = ymd(new Date(m.getFullYear(), m.getMonth(), day));
          if (!inRange[ds]) { html += '<span class="d out">' + day + '</span>'; continue; }
          if (ds < today()) { html += '<span class="d out">' + day + '</span>'; continue; }
          if (R.booked[ds]) { html += '<span class="d bk" title="Booked: ' + esc(R.booked[ds]) + '">' + day + '<small>Booked</small></span>'; continue; }
          html += '<button type="button" class="d ' + (R.removed[ds] ? 'off' : 'on') + '" data-d="' + ds + '">' + day + '</button>';
        }
        html += '</div>';
      }
      var sel = selectedDates(), removed = 0, booked = 0;
      dates.forEach(function (d) { if (R.booked[d] && d >= today()) booked++; else if (R.removed[d] && selectable(d)) removed++; });
      var amt = +f.amount.value || 0;
      html += '<div class="rcal-sum"><b>' + sel.length + ' day' + (sel.length === 1 ? '' : 's') + ' selected</b>' +
        (removed ? ' · ' + removed + ' removed' : '') +
        (booked ? ' · <span style="color:var(--danger)">' + booked + ' already booked (skipped)</span>' : '') +
        (R.list ? '' : ' · checking availability…') +
        (amt && sel.length ? '<br>' + money(amt) + ' per day × ' + sel.length + ' = <b>' + money(amt * sel.length) + '</b>' : '') +
        '</div>';
      box.innerHTML = html;
      box.querySelectorAll('[data-d]').forEach(function (el) {
        el.onclick = function () {
          var d = el.dataset.d;
          if (R.removed[d]) delete R.removed[d]; else R.removed[d] = 1;
          drawCal();
        };
      });
      box.querySelectorAll('[data-wd]').forEach(function (el) {
        el.onclick = function () {
          var wd = +el.dataset.wd;
          var same = rangeDates().filter(function (d) { return parse(d).getDay() === wd && selectable(d); });
          var anyOn = same.some(function (d) { return !R.removed[d]; });
          same.forEach(function (d) { if (anyOn) R.removed[d] = 1; else delete R.removed[d]; });
          drawCal();
        };
      });
    }

    function setMode() {
      var range = isRange();
      $('#oneBox').classList.toggle('hidden', range);
      $('#rangeBox').classList.toggle('hidden', !range);
      $('#amtLabel').textContent = range ? 'Amount per day (₹)' : 'Amount (₹)';
      if (range) loadRange();
    }

    if (!editing) {
      f.querySelectorAll('input[name=mode]').forEach(function (r) { r.onchange = setMode; });
      f.from.onchange = function () {
        if (f.from.value && (!f.to.value || f.to.value < f.from.value)) f.to.value = addDays(f.from.value, 6);
        loadRange();
      };
      f.to.onchange = loadRange;
    }
    f.start.onchange = function () {
      var s = +f.start.value, e = Math.max(+f.end.value, s + 1);
      f.end.innerHTML = hourOptions(s + 1, c, Math.min(e, c));
      autoAmount();
    };
    f.end.onchange = autoAmount;
    f.querySelectorAll('input[name=net]').forEach(function (r) { r.onchange = autoAmount; });
    f.amount.oninput = function () { amountTouched = true; if (isRange()) drawCal(); };
    autoAmount();

    // Pick a customer from the phone's contacts (Android Chrome; iPhones don't allow this for websites).
    function setPhone(tel) {
      f.phone.value = String(tel).replace(/[^\d+]/g, '');
      $('#phoneChoices').classList.add('hidden');
    }
    if ($('#pickContact')) $('#pickContact').onclick = function () {
      navigator.contacts.select(['name', 'tel'], { multiple: false }).then(function (picked) {
        var ct = picked && picked[0];
        if (!ct) return;
        var name = (ct.name || []).filter(Boolean)[0];
        var tels = (ct.tel || []).map(function (t) { return String(t).trim(); }).filter(Boolean)
          .filter(function (t, i, a) { return a.indexOf(t) === i; });
        if (name && !f.name.value.trim()) f.name.value = name;
        if (!tels.length) { toast('That contact has no phone number.', true); return; }
        if (tels.length === 1) { setPhone(tels[0]); return; }
        // More than one number: let the admin choose.
        var box = $('#phoneChoices');
        box.innerHTML = '<span class="muted">Which number?</span>' + tels.map(function (t) {
          return '<button type="button" class="btn small" data-tel="' + esc(t) + '">' + esc(t) + '</button>';
        }).join('');
        box.classList.remove('hidden');
        box.querySelectorAll('[data-tel]').forEach(function (el) { el.onclick = function () { setPhone(el.dataset.tel); }; });
      }).catch(function () { /* the admin closed the contacts list */ });
    };

    var noPhoneOk = false;
    f.phone.addEventListener('input', function () { noPhoneOk = false; });
    f.onsubmit = function (e) {
      e.preventDefault();
      var range = isRange();
      var data = {
        id: b.id || '', date: f.date.value, net: f.net.value, start: +f.start.value, end: +f.end.value,
        name: f.name.value.trim(), phone: f.phone.value.trim(), players: f.players.value, amount: f.amount.value,
        paid: f.paid.value, notes: f.notes.value
      };
      var dates = range ? selectedDates() : [];
      var digits = data.phone.replace(/\D/g, '').length;
      var err = range && !dates.length ? 'Pick at least one day in the range.' :
        !range && !data.date ? 'Pick a date.' : !data.name ? 'Enter the customer name.' :
        digits && digits < 10 ? 'Phone number looks too short. Enter at least 10 digits, or leave it empty.' : '';
      if (err) { $('#formError').textContent = err; return; }
      if (!digits && !noPhoneOk) {
        askBox('No phone number', 'Without a phone number, the WhatsApp confirmation will not work for this booking. Save it anyway?',
          'Save without phone', 'Add phone').then(function (yes) {
          if (yes) { noPhoneOk = true; f.requestSubmit ? f.requestSubmit() : f.onsubmit({ preventDefault: function () {} }); }
          else f.phone.focus();
        });
        return;
      }
      var btn = f.querySelector('button[type=submit]');
      var label = editing ? 'Save changes' : 'Book';
      btn.disabled = true; btn.textContent = range ? 'Saving ' + dates.length + ' days…' : 'Saving…';
      $('#formError').textContent = '';
      var call = range ? api('saveMany', { booking: data, dates: dates }) : api('save', { booking: data });
      call.then(function (saved) {
        applyLocal(range ? saved : [saved]);
        if (range) { load(true); openSeriesSaved(saved); return; }
        if (S.view === 'day' && saved.date !== S.date) S.date = saved.date;
        load(true);
        openBooking(saved, !editing);
      }).catch(function (er) {
        $('#formError').textContent = er.message;
        btn.disabled = false; btn.textContent = label;
        if (range) { // someone may have just booked: re-check the calendar with fresh data
          R.key = ''; monthsBetween(dates[0], dates[dates.length - 1]).forEach(function (k) { if (S.months[k]) S.months[k].at = 0; });
          loadRange();
        }
      });
    };
  }

  /* ───────── Menu ───────── */
  function closeMenu() { $('#menu').classList.add('hidden'); }
  $('#menuBtn').onclick = function () { $('#menu').classList.toggle('hidden'); };
  $('#menu').addEventListener('click', function (e) {
    if (e.target.id === 'menu') return closeMenu();
    var btn = e.target.closest('button[data-act]');
    if (!btn) return;
    closeMenu();
    ({ password: openPassword, admins: openAdmins, settings: openSettings, email: emailMonth, logout: function () { logout(false); } })[btn.dataset.act]();
  });

  function openPassword() {
    openModal(head('Change my password') +
      '<form id="pf"><label>Current password<input type="password" name="old" autocomplete="current-password" required></label>' +
      '<label>New password<input type="password" name="nw" autocomplete="new-password" minlength="6" required></label>' +
      '<label>New password again<input type="password" name="nw2" autocomplete="new-password" required></label>' +
      '<p id="pErr" class="error"></p><button class="btn primary wide">Change password</button></form>');
    $('#pf').onsubmit = function (e) {
      e.preventDefault();
      var f = e.target;
      if (f.nw.value.length < 6) return ($('#pErr').textContent = 'At least 6 characters.');
      if (f.nw.value !== f.nw2.value) return ($('#pErr').textContent = 'The new passwords do not match.');
      api('changePassword', { oldPassword: f.old.value, newPassword: f.nw.value })
        .then(function (r) { S.token = r.token; localStorage.setItem('nb_token', r.token); closeModal(); toast('Password changed'); })
        .catch(function (er) { $('#pErr').textContent = er.message; });
    };
  }

  function openSettings() {
    var s = S.settings;
    openModal(head('Settings') +
      '<form id="sf"><div class="row2"><label>Opens at<select name="openHour">' + hourOptions(0, 23, s.openHour) + '</select></label>' +
      '<label>Closes at<select name="closeHour">' + hourOptions(1, 24, s.closeHour) + '</select></label></div>' +
      '<label>Rate per net per hour (₹)<input name="rate" type="number" inputmode="decimal" min="0" value="' + s.rate + '"></label>' +
      '<p class="muted" style="margin-top:-6px;font-size:13px">Used to fill the amount for you. 0 = type it in each time. Both nets = 2× the rate.</p>' +
      '<label>WhatsApp country code<input name="countryCode" inputmode="numeric" value="' + esc(s.countryCode) + '"></label>' +
      '<p id="sErr" class="error"></p><button class="btn primary wide">Save settings</button></form>');
    $('#sf').onsubmit = function (e) {
      e.preventDefault();
      var f = e.target;
      api('saveSettings', { settings: { openHour: f.openHour.value, closeHour: f.closeHour.value, rate: f.rate.value || 0, countryCode: f.countryCode.value } })
        .then(function (ns) { S.settings = ns; saveLocal(); closeModal(); toast('Settings saved'); load(true); })
        .catch(function (er) { $('#sErr').textContent = er.message; });
    };
  }

  function emailMonth() {
    if (!confirm('Email this month’s bookings (as an Excel sheet) to ' + S.user.email + '?\nNothing will be deleted.')) return;
    api('emailMonth').then(function (r) { toast('Sent ' + r.count + ' booking(s) to ' + r.email); })
      .catch(function (e) { toast(e.message, true); });
  }

  /* ───────── Manage admins (Super Admin) ───────── */
  function openAdmins() {
    openModal(head('Manage admins') + '<p class="empty">Loading…</p>');
    api('listAdmins').then(function (list) {
      var html = head('Manage admins') + list.map(function (a) {
        return '<div class="admin-row"><div class="who"><b>' + esc(a.name) + '</b> ' +
          (a.role === 'super' ? '<span class="tag">Super</span>' : '') +
          '<small>' + esc(a.username) + ' · ' + esc(a.email) + '</small></div><div class="btns">' +
          '<button class="btn small" data-edit="' + esc(a.username) + '">Edit</button>' +
          (a.role === 'super' ? '' :
            '<button class="btn small" data-reset="' + esc(a.username) + '">Password</button>' +
            '<button class="btn small danger" data-del="' + esc(a.username) + '">Remove</button>') +
          '</div></div>';
      }).join('') +
        '<p class="muted" style="font-size:13px">Everyone listed gets the monthly Excel sheet by email.</p>' +
        '<div class="actions"><button class="btn primary" id="addAdmin">＋ Add admin</button></div>';
      openModal(html);
      var by = function (u) { return list.filter(function (a) { return a.username === u; })[0]; };
      $('#addAdmin').onclick = function () { adminForm(null); };
      $('#modalBody').querySelectorAll('[data-edit]').forEach(function (b) { b.onclick = function () { adminForm(by(b.dataset.edit)); }; });
      $('#modalBody').querySelectorAll('[data-reset]').forEach(function (b) {
        b.onclick = function () {
          var pw = prompt('New password for ' + b.dataset.reset + ' (at least 6 characters):');
          if (!pw) return;
          api('resetPassword', { username: b.dataset.reset, password: pw })
            .then(function () { toast('Password changed. Tell ' + b.dataset.reset + ' the new password.'); })
            .catch(function (e) { toast(e.message, true); });
        };
      });
      $('#modalBody').querySelectorAll('[data-del]').forEach(function (b) {
        b.onclick = function () {
          if (!confirm('Remove admin ' + b.dataset.del + '? They will be logged out on every phone.')) return;
          api('removeAdmin', { username: b.dataset.del }).then(function () { toast('Admin removed'); openAdmins(); })
            .catch(function (e) { toast(e.message, true); });
        };
      });
    }).catch(function (e) { closeModal(); toast(e.message, true); });
  }

  function adminForm(a) {
    var editing = !!a;
    openModal(head(editing ? 'Edit ' + a.name : 'Add admin') +
      '<form id="af"><label>Name<input name="name" value="' + esc(a && a.name) + '" required></label>' +
      '<label>Username<input name="username" autocapitalize="none" value="' + esc(a && a.username) + '"' + (editing ? ' disabled' : ' required') + '></label>' +
      '<label>Email (gets the monthly sheet)<input name="email" type="email" value="' + esc(a && a.email) + '" required></label>' +
      (editing ? '' : '<label>Password<input name="password" type="text" autocomplete="off" minlength="6" required></label>') +
      '<p id="aErr" class="error"></p><div class="actions"><button type="button" class="btn" id="aBack">Back</button>' +
      '<button class="btn primary">' + (editing ? 'Save' : 'Add admin') + '</button></div></form>');
    $('#aBack').onclick = openAdmins;
    $('#af').onsubmit = function (e) {
      e.preventDefault();
      var f = e.target;
      var payload = { username: editing ? a.username : f.username.value, name: f.name.value, email: f.email.value };
      if (!editing) payload.password = f.password.value;
      api(editing ? 'updateAdmin' : 'addAdmin', { admin: payload })
        .then(function (r) {
          if (S.user.username === r.username) { S.user.name = r.name; S.user.email = r.email; }
          toast(editing ? 'Saved' : 'Admin added. Share the username and password with them.');
          openAdmins();
        })
        .catch(function (er) { $('#aErr').textContent = er.message; });
    };
  }

  /* ───────── wiring ───────── */
  document.querySelectorAll('.tabs button').forEach(function (b) { b.onclick = function () { setView(b.dataset.view); }; });
  $('#prevBtn').onclick = function () { step(-1); };
  $('#nextBtn').onclick = function () { step(1); };
  $('#todayBtn').onclick = function () { S.date = today(); load(); };
  $('#refreshBtn').onclick = function () { refreshAll().then(function () { toast('Up to date'); }); };
  $('#fab').onclick = function () {
    var d = S.view === 'day' ? S.date : today();
    var h = d === today() ? Math.floor(nowHour()) : S.settings.openHour;
    openForm({ date: d < today() ? today() : d, net: 'L', start: h, end: h + 1 });
  };
  $('#dateLabel').onclick = function () {
    if (S.view === 'upcoming') return;
    var p = $('#datePicker');
    p.value = S.date;
    if (p.showPicker) { try { p.showPicker(); return; } catch (e) { /* fall through */ } }
    p.focus(); p.click();
  };
  $('#datePicker').onchange = function () { if (this.value) { S.date = this.value; load(); } };

  // Keep everyone's phone up to date: refresh every minute, and when the app is reopened.
  setInterval(function () {
    if (S.user && document.visibilityState === 'visible' && $('#modal').classList.contains('hidden')) refreshAll();
  }, 60000);
  document.addEventListener('visibilitychange', function () {
    if (S.user && document.visibilityState === 'visible') refreshAll();
  });

  /* ───────── start ───────── */
  if (!CONFIG.API_URL) showLogin('Setup needed: add the Apps Script URL in config.js.');
  else if (!S.token) showLogin();
  else if (loadLocal()) startApp(); // open at once with what's saved on the phone; fresh data follows
  else {
    api('me').then(function (r) { S.user = r.user; S.settings = r.settings; S.booted = true; startApp(); })
      .catch(function (e) { if (S.token) showLogin(e.message); });
  }
})();
