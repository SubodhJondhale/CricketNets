/**
 * Neo Cricket Club net booking — backend.
 *
 * This runs free inside Google Apps Script, attached to your Google Sheet.
 * The Sheet is the database. There is no server for you to run or pay for.
 *
 * Tabs it creates:  Bookings · Admins · Settings
 * See README.md for setup steps.
 */

var BOOKING_COLS = ['id', 'date', 'net', 'start', 'end', 'name', 'phone', 'players', 'amount', 'paid', 'notes',
  'createdBy', 'createdAt', 'updatedBy', 'updatedAt', 'groupId'];
var ADMIN_COLS = ['username', 'name', 'email', 'role', 'salt', 'hash', 'ver', 'active'];
var SETTING_COLS = ['key', 'value'];
var DEFAULT_SETTINGS = { openHour: '4', closeHour: '24', rate: '0', countryCode: '91' };
var TOKEN_DAYS = 30;
var NET_NAMES = { L: 'Left Net', R: 'Right Net', B: 'Both Nets' };
var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/* ───────────────────────── Web app entry points ───────────────────────── */

function doGet() {
  return ContentService.createTextOutput('Cricket Net Booking API is running.');
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    out = { ok: true, data: route_(req) };
  } catch (err) {
    out = { ok: false, error: (err && err.message) || String(err), code: (err && err.code) || '' };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function route_(req) {
  var action = req.action;
  if (action === 'login') return login_(req);

  var user = auth_(req.token);
  switch (action) {
    case 'me': return { user: publicAdmin_(user), settings: getSettings_() };
    // One call when the app opens or refreshes: who I am, the settings and the bookings.
    case 'boot': return { user: publicAdmin_(user), settings: getSettings_(), bookings: listBookings_(req) };
    case 'list': return listBookings_(req);
    case 'save': return saveBooking_(req, user);
    case 'saveMany': return saveMany_(req, user);
    case 'cancel': return cancelBooking_(req);
    case 'changePassword': return changePassword_(req, user);
  }

  if (user.role !== 'super') throw fail_('Only the Super Admin can do this.');
  switch (action) {
    case 'saveSettings': return saveSettings_(req.settings || {});
    case 'listAdmins': return admins_().map(publicAdmin_);
    case 'addAdmin': return publicAdmin_(createAdmin_(req.admin || {}, 'admin'));
    case 'updateAdmin': return updateAdmin_(req.admin || {});
    case 'resetPassword': return resetPassword_(req.username, req.password);
    case 'removeAdmin': return removeAdmin_(req.username, user);
    case 'emailMonth': return emailCurrentMonth_(user.email);
  }
  throw fail_('Unknown action.');
}

/* ───────────────────────── Sheet helpers ───────────────────────── */

function fail_(message, code) {
  var e = new Error(message);
  e.code = code || '';
  return e;
}

function props_() { return PropertiesService.getScriptProperties(); }
function tz_() { return Session.getScriptTimeZone() || 'Asia/Kolkata'; }
function nowStr_() { return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd HH:mm'); }
function pad_(n) { return (n < 10 ? '0' : '') + n; }

function ss_() {
  var id = props_().getProperty('SHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) throw fail_('Setup is not done yet. Open the Google Sheet and run Cricket Nets → Setup.');
  return active;
}

function sheet_(name, cols) {
  var book = ss_();
  var sh = book.getSheetByName(name);
  if (!sh) sh = book.insertSheet(name);
  if (sh.getLastRow() === 0) {
    writeRow_(sh, 1, cols);
    sh.getRange(1, 1, 1, cols.length).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else if (sh.getLastColumn() < cols.length) {
    writeRow_(sh, 1, cols); // a newer version added a column: add its header
    sh.getRange(1, 1, 1, cols.length).setFontWeight('bold');
  }
  return sh;
}

// Everything is written as plain text so Sheets never turns dates or phone numbers into something else.
function writeRow_(sh, row, values) {
  sh.getRange(row, 1, 1, values.length).setNumberFormat('@')
    .setValues([values.map(function (v) { return v == null ? '' : String(v); })]);
}

function readAll_(sh, cols) {
  var last = sh.getLastRow();
  if (last < 2) return [];
  var values = sh.getRange(2, 1, last - 1, cols.length).getValues();
  var tz = tz_();
  var out = [];
  values.forEach(function (r, i) {
    var o = { _row: i + 2 };
    cols.forEach(function (c, j) {
      var v = r[j];
      if (v instanceof Date) v = Utilities.formatDate(v, tz, c === 'date' ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm');
      o[c] = v == null ? '' : String(v);
    });
    if (o[cols[0]] !== '') out.push(o);
  });
  return out;
}

function rewrite_(sh, cols, rows) {
  var last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, cols.length).clearContent();
  if (!rows.length) return;
  sh.getRange(2, 1, rows.length, cols.length).setNumberFormat('@').setValues(rows.map(function (r) {
    return cols.map(function (c) { return r[c] == null ? '' : String(r[c]); });
  }));
}

function hourLabel_(h) {
  var hh = h % 24;
  return (hh % 12 || 12) + (hh < 12 ? ' AM' : ' PM');
}

/* ───────────────────────── Speed: short-term cache ─────────────────────────
 * Reading the Sheet is the slow part of every request, so admins, settings and bookings are
 * kept in Apps Script's free cache for up to 10 minutes. Every change clears the cache, so
 * the website never shows stale data. Changes made by hand in the Sheet show within 10 minutes.
 */
var CACHE_SECONDS = 600;
function cache_() { return CacheService.getScriptCache(); }

function cacheGetJson_(key) {
  try {
    var c = cache_(), n = Number(c.get(key + '_n') || 0);
    if (!n) return null;
    var keys = [];
    for (var i = 0; i < n; i++) keys.push(key + '_' + i);
    var parts = c.getAll(keys), str = '';
    for (var j = 0; j < n; j++) {
      if (parts[keys[j]] == null) return null;
      str += parts[keys[j]];
    }
    return JSON.parse(str);
  } catch (e) {
    return null;
  }
}

function cachePutJson_(key, value) {
  try {
    var str = JSON.stringify(value), size = 30000, parts = {}, n = Math.max(1, Math.ceil(str.length / size));
    if (n > 60) return; // too big to cache: just read the Sheet
    for (var i = 0; i < n; i++) parts[key + '_' + i] = str.substr(i * size, size);
    var c = cache_();
    c.putAll(parts, CACHE_SECONDS);
    c.put(key + '_n', String(n), CACHE_SECONDS);
  } catch (e) { /* cache is only a speed-up */ }
}

function cacheClear_(key) { try { cache_().remove(key + '_n'); } catch (e) { /* ignore */ } }

/* ───────────────────────── Settings ───────────────────────── */

function getSettings_() {
  var cached = cacheGetJson_('settings');
  if (cached) return cached;
  var s = {};
  Object.keys(DEFAULT_SETTINGS).forEach(function (k) { s[k] = DEFAULT_SETTINGS[k]; });
  readAll_(sheet_('Settings', SETTING_COLS), SETTING_COLS).forEach(function (r) { s[r.key] = r.value; });
  var out = {
    openHour: parseInt(s.openHour, 10),
    closeHour: parseInt(s.closeHour, 10),
    rate: Number(s.rate) || 0,
    countryCode: String(s.countryCode).replace(/\D/g, '') || '91'
  };
  cachePutJson_('settings', out);
  return out;
}

function saveSettings_(input) {
  var open = parseInt(input.openHour, 10), close = parseInt(input.closeHour, 10);
  var rate = Number(input.rate), cc = String(input.countryCode == null ? '' : input.countryCode).replace(/\D/g, '');
  if (!(open >= 0 && open <= 23)) throw fail_('Opening hour is not valid.');
  if (!(close > open && close <= 24)) throw fail_('Closing hour must be after the opening hour.');
  if (!(rate >= 0)) throw fail_('Rate must be 0 or more.');
  if (!/^\d{1,4}$/.test(cc)) throw fail_('Country code must be 1 to 4 digits, e.g. 91.');
  var sh = sheet_('Settings', SETTING_COLS);
  rewrite_(sh, SETTING_COLS, [
    { key: 'openHour', value: open }, { key: 'closeHour', value: close },
    { key: 'rate', value: rate }, { key: 'countryCode', value: cc }
  ]);
  cacheClear_('settings');
  return getSettings_();
}

/* ───────────────────────── Admins & login ───────────────────────── */

function adminsFresh_() {
  var list = readAll_(sheet_('Admins', ADMIN_COLS), ADMIN_COLS);
  cachePutJson_('admins', list);
  return list;
}
function admins_() { return cacheGetJson_('admins') || adminsFresh_(); }
// Writes always look the row up again in the Sheet, so a cached row number is never used.
function freshAdminRow_(username) {
  var a = adminsFresh_().filter(function (x) { return x.username === username; })[0];
  if (!a) throw fail_('Admin not found.');
  return a._row;
}

function findAdmin_(username) {
  var u = String(username || '').trim().toLowerCase();
  var list = admins_();
  for (var i = 0; i < list.length; i++) if (list[i].username === u && list[i].active !== 'no') return list[i];
  return null;
}

function publicAdmin_(a) { return { username: a.username, name: a.name, email: a.email, role: a.role }; }

function hash_(salt, password) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + password, Utilities.Charset.UTF_8);
  for (var i = 0; i < 200; i++) bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes);
  return Utilities.base64Encode(bytes);
}

function checkPassword_(pw) {
  if (String(pw || '').length < 6) throw fail_('Password must be at least 6 characters.');
}

function checkEmail_(email) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail_('Enter a valid email address.');
}

function createAdmin_(d, role) {
  var username = String(d.username || '').trim().toLowerCase();
  var name = String(d.name || '').trim().slice(0, 50);
  var email = String(d.email || '').trim();
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) throw fail_('Username: 3–30 letters or numbers, no spaces.');
  if (!name) throw fail_('Enter a name.');
  checkEmail_(email);
  checkPassword_(d.password);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (adminsFresh_().some(function (a) { return a.username === username; })) throw fail_('That username is already taken.');
    var salt = Utilities.getUuid();
    var rec = { username: username, name: name, email: email, role: role, salt: salt, hash: hash_(salt, String(d.password)), ver: 1, active: 'yes' };
    var sh = sheet_('Admins', ADMIN_COLS);
    writeRow_(sh, sh.getLastRow() + 1, ADMIN_COLS.map(function (c) { return rec[c]; }));
    cacheClear_('admins');
    return rec;
  } finally {
    lock.releaseLock();
  }
}

function saveAdminRow_(a) {
  writeRow_(sheet_('Admins', ADMIN_COLS), freshAdminRow_(a.username), ADMIN_COLS.map(function (c) { return a[c]; }));
  cacheClear_('admins');
}

function updateAdmin_(d) {
  var a = findAdmin_(d.username);
  if (!a) throw fail_('Admin not found.');
  var name = String(d.name || '').trim().slice(0, 50), email = String(d.email || '').trim();
  if (!name) throw fail_('Enter a name.');
  checkEmail_(email);
  a.name = name;
  a.email = email;
  saveAdminRow_(a);
  return publicAdmin_(a);
}

function setPassword_(a, password) {
  checkPassword_(password);
  a.salt = Utilities.getUuid();
  a.hash = hash_(a.salt, String(password));
  a.ver = (parseInt(a.ver, 10) || 1) + 1; // logs out every device that used the old password
  saveAdminRow_(a);
}

function resetPassword_(username, password) {
  var a = findAdmin_(username);
  if (!a) throw fail_('Admin not found.');
  setPassword_(a, password);
  return true;
}

function removeAdmin_(username, me) {
  var a = findAdmin_(username);
  if (!a) throw fail_('Admin not found.');
  if (a.role === 'super' || a.username === me.username) throw fail_('The Super Admin cannot be removed.');
  sheet_('Admins', ADMIN_COLS).deleteRow(freshAdminRow_(a.username));
  cacheClear_('admins');
  return true;
}

function changePassword_(req, user) {
  if (hash_(user.salt, String(req.oldPassword || '')) !== user.hash) throw fail_('Current password is wrong.');
  setPassword_(user, req.newPassword);
  return { token: makeToken_(user) };
}

function secret_() {
  var s = props_().getProperty('TOKEN_SECRET');
  if (!s) throw fail_('Setup is not done yet. Open the Google Sheet and run Cricket Nets → Setup.');
  return s;
}

function makeToken_(a) {
  var exp = Date.now() + TOKEN_DAYS * 864e5;
  var p = Utilities.base64EncodeWebSafe(a.username + '|' + exp + '|' + a.ver, Utilities.Charset.UTF_8);
  var sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(p, secret_()));
  return p + '.' + sig;
}

function auth_(token) {
  var bad = fail_('Please log in again.', 'AUTH');
  var parts = String(token || '').split('.');
  if (parts.length !== 2) throw bad;
  var sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(parts[0], secret_()));
  if (sig !== parts[1]) throw bad;
  var payload = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString().split('|');
  if (Date.now() > Number(payload[1])) throw bad;
  var a = findAdmin_(payload[0]);
  if (!a || String(a.ver) !== payload[2]) throw bad;
  return a;
}

function login_(req) {
  var u = String(req.username || '').trim().toLowerCase();
  var cache = CacheService.getScriptCache();
  var key = 'fail_' + u;
  var fails = Number(cache.get(key) || 0);
  if (fails >= 5) throw fail_('Too many wrong tries. Please wait 15 minutes.');
  var a = findAdmin_(u);
  if (!a || hash_(a.salt, String(req.password || '')) !== a.hash) {
    cache.put(key, String(fails + 1), 900);
    throw fail_('Wrong username or password.');
  }
  cache.remove(key);
  return { token: makeToken_(a), user: publicAdmin_(a), settings: getSettings_() };
}

/* ───────────────────────── Bookings ───────────────────────── */

function bookingsSheet_() { return sheet_('Bookings', BOOKING_COLS); }

function toBooking_(r) {
  return {
    id: r.id, date: r.date, net: r.net, start: Number(r.start), end: Number(r.end),
    name: r.name, phone: r.phone, players: Number(r.players) || 0, amount: Number(r.amount) || 0,
    paid: r.paid, notes: r.notes, createdBy: r.createdBy, createdAt: r.createdAt,
    updatedBy: r.updatedBy, updatedAt: r.updatedAt, groupId: r.groupId || ''
  };
}

function sortBookings_(a, b) {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.start - b.start) || (a.net < b.net ? -1 : 1);
}

function listBookings_(req) {
  var from = String(req.from || '0000-01-01'), to = String(req.to || '9999-12-31');
  var rows = cacheGetJson_('bookings');
  if (!rows) { rows = readAll_(bookingsSheet_(), BOOKING_COLS); cachePutJson_('bookings', rows); }
  return rows
    .filter(function (r) { return r.date >= from && r.date <= to; })
    .map(toBooking_).sort(sortBookings_);
}

function cleanBooking_(d, s) {
  var b = {
    date: String(d.date || ''),
    net: String(d.net || ''),
    start: parseInt(d.start, 10),
    end: parseInt(d.end, 10),
    name: String(d.name || '').trim().slice(0, 80),
    phone: String(d.phone || '').replace(/[^\d+]/g, '').slice(0, 16),
    players: Math.max(0, parseInt(d.players, 10) || 0),
    amount: Math.max(0, Number(d.amount) || 0),
    paid: d.paid === 'Paid' ? 'Paid' : 'Pending',
    notes: String(d.notes || '').trim().slice(0, 300)
  };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date)) throw fail_('Pick a valid date.');
  if (!NET_NAMES[b.net]) throw fail_('Pick a net.');
  if (!(b.start >= s.openHour && b.end <= s.closeHour && b.start < b.end)) {
    throw fail_('Time must be between ' + hourLabel_(s.openHour) + ' and ' + hourLabel_(s.closeHour) + '.');
  }
  if (!b.name) throw fail_('Enter the customer name.');
  var digits = b.phone.replace(/\D/g, '').length; // phone is optional, but if given it must be complete
  if (digits && digits < 10) throw fail_('Phone number looks too short. Enter at least 10 digits, or leave it empty.');
  return b;
}

function netsOverlap_(a, b) { return a === 'B' || b === 'B' || a === b; }

function findClash_(rows, b, ignoreId) {
  return rows.filter(function (r) {
    return r.id !== ignoreId && r.date === b.date && netsOverlap_(r.net, b.net) &&
      b.start < Number(r.end) && Number(r.start) < b.end;
  })[0];
}

var MAX_RANGE_DAYS = 180;

// Same net, time and customer on many days (a date range with some days removed).
function saveMany_(req, user) {
  var seen = {};
  var dates = (req.dates || []).map(String).filter(function (d) {
    if (seen[d] || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    return (seen[d] = true);
  }).sort();
  if (!dates.length) throw fail_('Pick at least one day.');
  if (dates.length > MAX_RANGE_DAYS) throw fail_('You can book up to ' + MAX_RANGE_DAYS + ' days at once.');
  var input = req.booking || {};
  var base = cleanBooking_(Object.assign({}, input, { date: dates[0] }), getSettings_());

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = bookingsSheet_();
    var rows = readAll_(sh, BOOKING_COLS);
    var clashes = dates.filter(function (d) {
      return findClash_(rows, Object.assign({}, base, { date: d }), '');
    });
    if (clashes.length) {
      var shown = clashes.slice(0, 5).map(function (d) { return dateParts_(d).label; }).join(', ');
      throw fail_('Already booked on ' + clashes.length + ' day(s): ' + shown + (clashes.length > 5 ? '…' : '') +
        '. Remove those days and try again.');
    }
    var now = nowStr_(), groupId = dates.length > 1 ? Utilities.getUuid() : '';
    var recs = dates.map(function (d) {
      var rec = { id: Utilities.getUuid(), groupId: groupId, createdBy: user.name, createdAt: now, updatedBy: '', updatedAt: '' };
      Object.keys(base).forEach(function (k) { rec[k] = base[k]; });
      rec.date = d;
      return rec;
    });
    sh.getRange(sh.getLastRow() + 1, 1, recs.length, BOOKING_COLS.length).setNumberFormat('@')
      .setValues(recs.map(function (r) { return BOOKING_COLS.map(function (c) { return r[c] == null ? '' : String(r[c]); }); }));
      cacheClear_('bookings');
    return recs.map(toBooking_);
  } finally {
    lock.releaseLock();
  }
}

function saveBooking_(req, user) {
  var input = req.booking || {};
  var b = cleanBooking_(input, getSettings_());
  var id = input.id ? String(input.id) : '';
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = bookingsSheet_();
    var rows = readAll_(sh, BOOKING_COLS);
    var existing = null;
    if (id) {
      existing = rows.filter(function (r) { return r.id === id; })[0];
      if (!existing) throw fail_('This booking no longer exists. Someone may have cancelled it.');
    }
    var clash = findClash_(rows, b, id);
    if (clash) {
      throw fail_('Already booked: ' + NET_NAMES[clash.net] + ', ' + hourLabel_(Number(clash.start)) + '–' +
        hourLabel_(Number(clash.end)) + ' (' + clash.name + ').');
    }
    var now = nowStr_();
    var rec = existing || { id: Utilities.getUuid(), createdBy: user.name, createdAt: now, updatedBy: '', updatedAt: '' };
    Object.keys(b).forEach(function (k) { rec[k] = b[k]; });
    if (existing) { rec.updatedBy = user.name; rec.updatedAt = now; }
    writeRow_(sh, existing ? existing._row : sh.getLastRow() + 1, BOOKING_COLS.map(function (c) { return rec[c]; }));
    cacheClear_('bookings');
    return toBooking_(rec);
  } finally {
    lock.releaseLock();
  }
}

// Cancelled bookings are removed, so they never show up in the monthly sheet.
// With series: true, this day and every later day of the same date-range booking are removed.
function cancelBooking_(req) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = bookingsSheet_();
    var rows = readAll_(sh, BOOKING_COLS);
    var r = rows.filter(function (x) { return x.id === String(req.id || ''); })[0];
    if (!r) throw fail_('This booking was already cancelled.');
    if (req.series && r.groupId) {
      var keep = rows.filter(function (x) { return !(x.groupId === r.groupId && x.date >= r.date); });
      rewrite_(sh, BOOKING_COLS, keep);
      cacheClear_('bookings');
      return { removed: rows.length - keep.length };
    }
    sh.deleteRow(r._row);
    cacheClear_('bookings');
    return { removed: 1 };
  } finally {
    lock.releaseLock();
  }
}

/* ───────────────────────── Monthly email ───────────────────────── */

function monthLabel_(key) { // 'yyyy-MM' → 'December 2026'
  return MONTHS[Number(key.slice(5, 7)) - 1] + ' ' + key.slice(0, 4);
}

function dateParts_(ymd) {
  var y = Number(ymd.slice(0, 4)), m = Number(ymd.slice(5, 7)), d = Number(ymd.slice(8, 10));
  return { label: d + ' ' + MONTHS[m - 1].slice(0, 3) + ' ' + y, day: DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] };
}

function summary_(list) {
  var s = { bookings: list.length, netHours: 0, collected: 0, pending: 0 };
  list.forEach(function (b) {
    s.netHours += (Number(b.end) - Number(b.start)) * (b.net === 'B' ? 2 : 1);
    if (b.paid === 'Paid') s.collected += Number(b.amount) || 0; else s.pending += Number(b.amount) || 0;
  });
  return s;
}

function buildXlsx_(title, list) {
  var header = ['Date', 'Day', 'Net', 'From', 'To', 'Hours', 'Customer', 'Phone', 'Players', 'Amount', 'Payment', 'Notes',
    'Booked By', 'Booked At', 'Last Edited By', 'Last Edited At'];
  var rows = list.slice().sort(sortBookings_).map(function (b) {
    var p = dateParts_(b.date), start = Number(b.start), end = Number(b.end);
    return [p.label, p.day, NET_NAMES[b.net], hourLabel_(start), hourLabel_(end), end - start, b.name, b.phone,
      Number(b.players) || 0, Number(b.amount) || 0, b.paid, b.notes, b.createdBy, b.createdAt, b.updatedBy, b.updatedAt];
  });
  var s = summary_(list);
  rows.push([]);
  rows.push(['Total', '', '', '', '', s.netHours + ' net-hours', s.bookings + ' bookings', '', '', s.collected + s.pending,
    'Collected ' + s.collected + ' / Pending ' + s.pending]);
  rows = rows.map(function (r) { while (r.length < header.length) r.push(''); return r; });

  var tmp = SpreadsheetApp.create(title);
  var sh = tmp.getSheets()[0];
  var all = sh.getRange(1, 1, rows.length + 1, header.length);
  all.setNumberFormat('@');
  [6, 9, 10].forEach(function (col) { sh.getRange(2, col, rows.length, 1).setNumberFormat('0'); });
  all.setValues([header].concat(rows));
  sh.getRange(1, 1, 1, header.length).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.autoResizeColumns(1, header.length);
  SpreadsheetApp.flush();

  var url = 'https://docs.google.com/spreadsheets/d/' + tmp.getId() + '/export?format=xlsx';
  var blob = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } })
    .getBlob().setName(title + '.xlsx');
  DriveApp.getFileById(tmp.getId()).setTrashed(true);
  return blob;
}

function sendMonthEmail_(key, list, recipients, note) {
  var title = 'Neo Cricket Club Bookings - ' + monthLabel_(key);
  var s = summary_(list);
  var body = (note ? note + '\n\n' : '') +
    'Attached: all bookings for ' + monthLabel_(key) + '.\n\n' +
    'Bookings: ' + s.bookings + '\n' +
    'Net-hours used: ' + s.netHours + '\n' +
    'Collected: Rs ' + s.collected + '\n' +
    'Pending: Rs ' + s.pending + '\n';
  MailApp.sendEmail({ to: recipients.join(','), subject: title, body: body, attachments: [buildXlsx_(title, list)] });
}

/**
 * Runs by itself on the 1st of every month (about 1 AM).
 * Emails every finished month to all admins, then removes those rows.
 * If a month is ever missed, it is picked up the next time.
 */
function monthlyJob() {
  var monthStart = Utilities.formatDate(new Date(), tz_(), 'yyyy-MM') + '-01';
  var old = readAll_(bookingsSheet_(), BOOKING_COLS).filter(function (r) { return r.date < monthStart; });
  if (!old.length) return 'Nothing to send.';
  var recipients = admins_().map(function (a) { return a.email; }).filter(String);
  if (!recipients.length) throw fail_('No admin email addresses to send to.');

  var byMonth = {};
  old.forEach(function (r) { (byMonth[r.date.slice(0, 7)] = byMonth[r.date.slice(0, 7)] || []).push(r); });
  var sent = {};
  Object.keys(byMonth).sort().forEach(function (key) {
    sendMonthEmail_(key, byMonth[key], recipients);
    byMonth[key].forEach(function (r) { sent[r.id] = true; });
  });

  // Only rows that were emailed are removed.
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = bookingsSheet_();
    rewrite_(sh, BOOKING_COLS, readAll_(sh, BOOKING_COLS).filter(function (r) { return !sent[r.id]; }));
    cacheClear_('bookings');
  } finally {
    lock.releaseLock();
  }
  return 'Sent ' + Object.keys(byMonth).length + ' month(s) to ' + recipients.join(', ');
}

// Super Admin's "Email this month to me" button. Sends a copy; deletes nothing.
function emailCurrentMonth_(email) {
  checkEmail_(email || '');
  var key = Utilities.formatDate(new Date(), tz_(), 'yyyy-MM');
  var list = readAll_(bookingsSheet_(), BOOKING_COLS).filter(function (r) { return r.date.slice(0, 7) === key; });
  sendMonthEmail_(key, list, [email], 'Copy requested from the website. Nothing has been deleted.');
  return { email: email, count: list.length };
}

/* ───────────────────────── Setup (run from the Sheet menu) ───────────────────────── */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Cricket Nets')
    .addItem('1. Setup & create Super Admin', 'menuSetup')
    .addItem('Send this month to me (test email)', 'menuTestEmail')
    .addItem('Reset Super Admin password', 'menuResetSuper')
    .addToUi();
}

function setup_() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  props_().setProperty('SHEET_ID', book.getId());
  if (!props_().getProperty('TOKEN_SECRET')) props_().setProperty('TOKEN_SECRET', Utilities.getUuid() + Utilities.getUuid());
  ['admins', 'settings', 'bookings'].forEach(cacheClear_);
  bookingsSheet_();
  sheet_('Admins', ADMIN_COLS);
  var st = sheet_('Settings', SETTING_COLS);
  if (st.getLastRow() < 2) saveSettings_(DEFAULT_SETTINGS);
  var blank = book.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0 && book.getSheets().length > 1) book.deleteSheet(blank);

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'monthlyJob') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('monthlyJob').timeBased().onMonthDay(1).atHour(1).create();
}

function ask_(ui, title, text) {
  var r = ui.prompt(title, text, ui.ButtonSet.OK_CANCEL);
  return r.getSelectedButton() === ui.Button.OK ? r.getResponseText().trim() : null;
}

function menuSetup() {
  var ui = SpreadsheetApp.getUi();
  try {
    setup_();
    if (admins_().some(function (a) { return a.role === 'super'; })) {
      ui.alert('Setup is done. The Super Admin already exists.\n\nMonthly email is on (1st of every month, about 1 AM).');
      return;
    }
    var username = ask_(ui, 'Super Admin (1 of 4)', 'Choose a username (letters/numbers, no spaces):');
    if (username === null) return;
    var name = ask_(ui, 'Super Admin (2 of 4)', 'Your name:');
    if (name === null) return;
    var email = ask_(ui, 'Super Admin (3 of 4)', 'Your email (the monthly sheet is sent here):');
    if (email === null) return;
    var password = ask_(ui, 'Super Admin (4 of 4)', 'Choose a password (at least 6 characters):');
    if (password === null) return;
    createAdmin_({ username: username, name: name, email: email, password: password }, 'super');
    ui.alert('Done! Super Admin "' + username.toLowerCase() + '" is ready.\n\n' +
      'Monthly email is on.\n\nNext: Extensions → Apps Script → Deploy → New deployment → Web app.');
  } catch (e) {
    ui.alert('Setup problem: ' + e.message);
  }
}

function menuTestEmail() {
  var ui = SpreadsheetApp.getUi();
  try {
    var email = Session.getEffectiveUser().getEmail();
    var r = emailCurrentMonth_(email);
    ui.alert('Sent ' + r.count + ' booking(s) to ' + r.email + '.');
  } catch (e) {
    ui.alert('Email problem: ' + e.message);
  }
}

function menuResetSuper() {
  var ui = SpreadsheetApp.getUi();
  try {
    var sup = admins_().filter(function (a) { return a.role === 'super'; })[0];
    if (!sup) { ui.alert('No Super Admin yet. Run Setup first.'); return; }
    var pw = ask_(ui, 'Reset password', 'New password for "' + sup.username + '" (at least 6 characters):');
    if (pw === null) return;
    setPassword_(sup, pw);
    ui.alert('Password changed. Log in again on the website.');
  } catch (e) {
    ui.alert('Problem: ' + e.message);
  }
}
