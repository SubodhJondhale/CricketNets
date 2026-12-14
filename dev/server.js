// Local test server: serves the website and runs apps-script/Code.gs with a fake Google backend.
// Run:  node dev/server.js   then open http://localhost:4321
// Test logins:  boss / boss123 (Super Admin)   ·   ravi / ravi123 (Admin)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { load } = require('./gas-shim');

const root = path.join(__dirname, '..');
const outDir = path.join(__dirname, 'out');
fs.mkdirSync(outDir, { recursive: true });
const gas = load(process.env.CODE || path.join(root, 'apps-script', 'Code.gs'), { outDir });
const G = gas.ctx;

// Seed: set up sheets, two accounts and a few bookings.
G.setup_();
G.createAdmin_({ username: 'boss', name: 'Owner', email: 'owner@example.com', password: 'boss123' }, 'super');
G.createAdmin_({ username: 'ravi', name: 'Ravi', email: 'ravi@example.com', password: 'ravi123' }, 'admin');
G.saveSettings_({ openHour: 4, closeHour: 24, rate: 500, countryCode: '91' });
const ymd = (d) => d.toISOString().slice(0, 10);
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(new Date(d.getTime() - d.getTimezoneOffset() * 6e4)); };
const owner = G.findAdmin_('boss'), ravi = G.findAdmin_('ravi');
[
  [owner, { date: day(0), net: 'L', start: 5, end: 7, name: 'Rahul Sharma', phone: '9876543210', players: 6, amount: 1000, paid: 'Paid' }],
  [ravi, { date: day(0), net: 'R', start: 6, end: 7, name: 'Kiran', phone: '9123456780', players: 4, amount: 500, paid: 'Pending' }],
  [ravi, { date: day(0), net: 'B', start: 9, end: 11, name: 'Young Stars Academy', phone: '9988776655', players: 20, amount: 2000, paid: 'Pending', notes: 'Team practice' }],
  [owner, { date: day(0), net: 'L', start: 18, end: 20, name: 'Evening Club', phone: '9000000004', players: 8, amount: 1000, paid: 'Pending' }],
  [owner, { date: day(1), net: 'L', start: 4, end: 6, name: 'Arjun', phone: '9000000001', players: 3, amount: 1000, paid: 'Paid' }],
  [owner, { date: day(3), net: 'R', start: 7, end: 8, name: 'Sameer', phone: '9000000002', amount: 500, paid: 'Pending' }],
  [ravi, { date: day(-2), net: 'L', start: 6, end: 8, name: 'Old booking', phone: '9000000003', amount: 1000, paid: 'Paid' }],
].forEach(([u, b]) => G.saveBooking_({ booking: b }, u));

const DELAY = Number(process.env.DELAY || 250); // DELAY=1500 feels like the real Google script
const calls = [];
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/api') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => setTimeout(() => {
      try { calls.push(JSON.parse(body).action); } catch (e) { /* ignore */ }
      const out = G.doPost({ postData: { contents: body } }).getContent();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(out);
    }, DELAY)); // Apps Script is not instant; mimic its delay
    return;
  }
  if (req.url === '/config.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' });
    return res.end("window.APP_CONFIG = { API_URL: '/api' };");
  }
  if (req.url === '/__monthly') { // simulate the 1st-of-month email job
    const result = G.monthlyJob();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ result, mails: gas.mails.map((m) => ({ to: m.to, subject: m.subject, body: m.body })) }, null, 2));
  }
  if (req.url === '/__calls') { // which server calls the website made (then resets the list)
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(calls.splice(0)));
  }
  if (req.url === '/__sheet') { // peek at the Bookings tab
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(gas.main.getSheetByName('Bookings').rows, null, 1));
  }
  if (req.url === '/?fakeContacts') { // computers have no contacts list: pretend to be an Android phone that does
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8').replace('<script src="config.js">',
      "<script>Object.defineProperty(navigator,'contacts',{value:{select:()=>Promise.resolve([{name:['Rohit Kumar'],tel:['+91 98111 22233','+91 98111 22233','098111 44455']}])}});</script>\n  <script src=\"config.js\">");
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(html);
  }
  const file = path.join(root, req.url === '/' ? 'index.html' : path.normalize(req.url).replace(/^[/\\]+/, ''));
  if (!file.startsWith(root) || !types[path.extname(file)] || !fs.existsSync(file)) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)], 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(Number(process.env.PORT || 4321), () => console.log('Test server: http://localhost:' + (process.env.PORT || 4321) + '  (boss/boss123, ravi/ravi123)'));
