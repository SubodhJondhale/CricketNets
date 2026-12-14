// Local stand-in for Google Apps Script, so Code.gs can be tested on this computer.
// Not deployed. Only used by dev/server.js.
const crypto = require('crypto');
const fs = require('fs');
const vm = require('vm');

const toBuf = (v) => (typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(Array.from(v, (b) => b & 255)));
const toSigned = (buf) => Array.from(buf, (b) => (b > 127 ? b - 256 : b));

class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) { const v = this.sh.cell(this.r + i, this.c + j); row.push(v == null ? '' : v); }
      out.push(row);
    }
    return out;
  }
  setValues(v) {
    if (v.length !== this.nr || v.some((r) => r.length !== this.nc)) throw new Error('setValues: size does not match range');
    v.forEach((row, i) => row.forEach((x, j) => this.sh.set(this.r + i, this.c + j, x)));
    return this;
  }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sh.set(this.r + i, this.c + j, ''); return this; }
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
}

class Sheet {
  constructor(name) { this.name = name; this.rows = []; }
  getName() { return this.name; }
  cell(r, c) { return (this.rows[r - 1] || [])[c - 1]; }
  set(r, c, v) { while (this.rows.length < r) this.rows.push([]); this.rows[r - 1][c - 1] = v; }
  getLastRow() {
    for (let i = this.rows.length; i > 0; i--) if ((this.rows[i - 1] || []).some((x) => x !== '' && x != null)) return i;
    return 0;
  }
  getLastColumn() {
    return this.rows.reduce((m, r) => { for (let j = (r || []).length; j > 0; j--) if (r[j - 1] !== '' && r[j - 1] != null) return Math.max(m, j); return m; }, 0);
  }
  getRange(r, c, nr = 1, nc = 1) { return new Range(this, r, c, nr, nc); }
  deleteRow(r) { this.rows.splice(r - 1, 1); }
  setFrozenRows() {}
  autoResizeColumns() {}
}

class Book {
  constructor(id, name) { this.id = id; this.name = name; this.sheets = [new Sheet('Sheet1')]; }
  getId() { return this.id; }
  getSheets() { return this.sheets; }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  insertSheet(n) { const s = new Sheet(n); this.sheets.push(s); return s; }
  deleteSheet(s) { this.sheets = this.sheets.filter((x) => x !== s); }
}

function formatDate(d, tz, fmt) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return fmt.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour).replace('mm', p.minute);
}

function load(codePath, opts = {}) {
  const books = {};
  const main = new Book('main-sheet', 'Cricket Nets');
  books[main.id] = main;
  const props = {}, cache = {}, mails = [];

  const ctx = {
    console,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => main,
      openById: (id) => { if (!books[id]) throw new Error('No sheet ' + id); return books[id]; },
      create: (name) => { const b = new Book('tmp-' + crypto.randomUUID(), name); books[b.id] = b; return b; },
      flush() {},
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, v) => toSigned(crypto.createHash(alg).update(toBuf(v)).digest()),
      computeHmacSha256Signature: (v, key) => toSigned(crypto.createHmac('sha256', toBuf(key)).update(toBuf(v)).digest()),
      base64Encode: (v) => toBuf(v).toString('base64'),
      base64EncodeWebSafe: (v) => toBuf(v).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64DecodeWebSafe: (s) => toSigned(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
      newBlob: (bytes) => ({ getDataAsString: () => toBuf(bytes).toString('utf8') }),
      getUuid: () => crypto.randomUUID(),
      formatDate,
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = String(v); } }) },
    CacheService: { getScriptCache: () => ({
      get: (k) => (k in cache ? cache[k] : null),
      put: (k, v) => { if (String(v).length > 100000) throw new Error('cache value too big'); cache[k] = String(v); },
      getAll: (keys) => Object.fromEntries(keys.filter((k) => k in cache).map((k) => [k, cache[k]])),
      putAll: (o) => { Object.keys(o).forEach((k) => { if (String(o[k]).length > 100000) throw new Error('too big'); cache[k] = String(o[k]); }); },
      remove: (k) => { delete cache[k]; },
    }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (s) => ({ setMimeType() { return this; }, getContent: () => s }),
    },
    Session: { getScriptTimeZone: () => 'Asia/Kolkata', getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
    MailApp: {
      sendEmail: (m) => {
        mails.push(m);
        if (opts.outDir) {
          m.attachments.forEach((a) => fs.writeFileSync(opts.outDir + '/' + a.name.replace(/\.xlsx$/, '.csv'), a.csv));
        }
      },
    },
    UrlFetchApp: {
      fetch: (url) => {
        const id = url.split('/d/')[1].split('/')[0];
        const sh = books[id].getSheets()[0];
        const csv = sh.rows.map((r) => r.map((v) => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\n');
        return { getBlob: () => ({ csv, setName(n) { this.name = n; return this; } }) };
      },
    },
    DriveApp: { getFileById: (id) => ({ setTrashed: () => { delete books[id]; } }) },
    ScriptApp: {
      getOAuthToken: () => 'dev-token',
      getProjectTriggers: () => [],
      deleteTrigger() {},
      newTrigger: () => { const c = { timeBased: () => c, onMonthDay: () => c, atHour: () => c, create: () => c }; return c; },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(codePath, 'utf8'), ctx, { filename: 'Code.gs' });
  return { ctx, main, mails, books, cache };
}

module.exports = { load };
