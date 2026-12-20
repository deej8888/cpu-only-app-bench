'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const url = require('node:url');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || 'tilt.sqlite';

const MACHINES = [
  { id: 'A', name: 'Orbit Rush', capacity: 2, base: 80 },
  { id: 'B', name: 'Neon Reef', capacity: 1, base: 100 },
  { id: 'C', name: 'Lucky Strike', capacity: 3, base: 60 },
  { id: 'D', name: 'Moon Rally', capacity: 1, base: 120 },
];
const MACHINE_MAP = {};
for (const m of MACHINES) MACHINE_MAP[m.id] = m;
const VALID_STATUSES = new Set(['booked', 'out', 'returned', 'cancelled']);
const ALLOWED_TRANSITIONS = {
  booked: new Set(['out', 'cancelled']),
  out: new Set(['returned']),
  returned: new Set(),
  cancelled: new Set(),
};

function ensureDbDir(dbPath) {
  const dir = path.dirname(path.resolve(dbPath));
  if (dir && dir !== '.') {
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  }
}
ensureDbDir(DB_PATH);
const db = new DatabaseSync(DB_PATH);
try { db.exec('PRAGMA journal_mode = WAL;'); } catch (_) {}
try { db.exec('PRAGMA busy_timeout = 10000;'); } catch (_) {}
try { db.exec('PRAGMA synchronous = FULL;'); } catch (_) {}
db.exec(`
  CREATE TABLE IF NOT EXISTS bookings (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    customer TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    items TEXT NOT NULL,
    total INTEGER NOT NULL,
    version INTEGER NOT NULL,
    status TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS idempotency (
    key TEXT PRIMARY KEY,
    booking_id TEXT NOT NULL,
    payload TEXT NOT NULL
  );
`);
try { db.exec('PRAGMA busy_timeout = 10000;'); } catch (_) {}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(body);
}
function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function parseStrictDate(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2026 || y > 2030) return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, m: mo, d, date: dt, str: value };
}
function dayDiff(a, b) {
  return Math.round((b.date.getTime() - a.date.getTime()) / 86400000);
}
function enumerateDays(startStr, endStr) {
  const s = parseStrictDate(startStr);
  const e = parseStrictDate(endStr);
  const days = [];
  let cur = new Date(s.date.getTime());
  while (cur.getTime() < e.date.getTime()) {
    const y = cur.getUTCFullYear();
    const mo = String(cur.getUTCMonth() + 1).padStart(2, '0');
    const d = String(cur.getUTCDate()).padStart(2, '0');
    days.push({ str: `${y}-${mo}-${d}`, dow: cur.getUTCDay(), date: new Date(cur.getTime()) });
    cur = new Date(cur.getTime() + 86400000);
  }
  return days;
}
function computeTotalCorrect(startStr, endStr, items) {
  const days = enumerateDays(startStr, endStr);
  let total = 0;
  for (const day of days) {
    const weekend = (day.dow === 0 || day.dow === 6);
    for (const id of Object.keys(items)) {
      const perDay = weekend ? MACHINE_MAP[id].base * 5 / 4 : MACHINE_MAP[id].base;
      total += perDay * items[id];
    }
  }
  return total;
}
function sortedItems(items) {
  const out = {};
  for (const m of MACHINES) {
    if (Object.prototype.hasOwnProperty.call(items, m.id)) out[m.id] = items[m.id];
  }
  return out;
}
function validateBookingPayload(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Request body must be an object.' };
  }
  const customerRaw = body.customer;
  if (typeof customerRaw !== 'string') return { error: 'Customer must be a string.' };
  const customer = customerRaw.trim();
  if (customer.length < 1 || customer.length > 60) return { error: 'Customer must be 1 to 60 characters.' };
  const s = parseStrictDate(body.start);
  if (!s) return { error: 'Start must be a real YYYY-MM-DD date in 2026-2030.' };
  const e = parseStrictDate(body.end);
  if (!e) return { error: 'End must be a real YYYY-MM-DD date in 2026-2030.' };
  const diff = dayDiff(s, e);
  if (diff < 1 || diff > 14) return { error: 'Rental must be 1 to 14 days.' };
  const itemsRaw = body.items;
  if (itemsRaw === null || typeof itemsRaw !== 'object' || Array.isArray(itemsRaw)) {
    return { error: 'Items must be an object.' };
  }
  const keys = Object.keys(itemsRaw);
  if (keys.length === 0) return { error: 'Items must not be empty.' };
  for (const k of keys) {
    if (!Object.prototype.hasOwnProperty.call(MACHINE_MAP, k)) return { error: 'Unknown machine id: ' + k };
    const v = itemsRaw[k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) {
      return { error: 'Quantities must be positive integers.' };
    }
  }
  const items = sortedItems(itemsRaw);
  const total = computeTotalCorrect(body.start, body.end, items);
  return { customer, start: body.start, end: body.end, items, total };
}
function canonicalPayload(v) {
  return JSON.stringify({ customer: v.customer, start: v.start, end: v.end, items: v.items });
}
function rowToBooking(row) {
  let items = {};
  try { items = JSON.parse(row.items); } catch (_) { items = {}; }
  items = sortedItems(items);
  return { id: row.id, customer: row.customer, start: row.start_date, end: row.end_date, items, total: row.total, version: row.version, status: row.status };
}
function fetchBookingById(id) {
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  return row ? rowToBooking(row) : null;
}
function checkCapacity(startStr, endStr, items, excludeId) {
  const rows = db.prepare("SELECT * FROM bookings WHERE status IN ('booked','out')").all();
  const days = enumerateDays(startStr, endStr);
  // usage[dayStr][machineId]
  const usage = {};
  for (const d of days) usage[d.str] = { A: 0, B: 0, C: 0, D: 0 };
  for (const row of rows) {
    if (excludeId && row.id === excludeId) continue;
    let parsed;
    try { parsed = JSON.parse(row.items); } catch (_) { continue; }
    for (const d of days) {
      if (d.str >= row.start_date && d.str < row.end_date) {
        for (const mid of Object.keys(parsed)) {
          if (usage[d.str] && Object.prototype.hasOwnProperty.call(usage[d.str], mid)) {
            usage[d.str][mid] += parsed[mid];
          }
        }
      }
    }
  }
  for (const d of days) {
    for (const mid of Object.keys(items)) {
      if (usage[d.str][mid] + items[mid] > MACHINE_MAP[mid].capacity) return false;
    }
  }
  return true;
}
function minAvailable(startStr, endStr) {
  const rows = db.prepare("SELECT * FROM bookings WHERE status IN ('booked','out')").all();
  const days = enumerateDays(startStr, endStr);
  const result = {};
  for (const m of MACHINES) {
    let minFree = m.capacity;
    for (const d of days) {
      let used = 0;
      for (const row of rows) {
        if (d.str >= row.start_date && d.str < row.end_date) {
          try {
            const parsed = JSON.parse(row.items);
            if (parsed[m.id]) used += parsed[m.id];
          } catch (_) {}
        }
      }
      const free = m.capacity - used;
      if (free < minFree) minFree = free;
    }
    result[m.id] = minFree;
  }
  return result;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1024 * 1024) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function parseJsonBody(req, res) {
  let text;
  try { text = await readBody(req); } catch (_) { sendError(res, 400, 'Invalid request body.'); return null; }
  if (!text || text.trim() === '') { sendError(res, 400, 'Request body must be valid JSON.'); return null; }
  try { return JSON.parse(text); } catch (_) { sendError(res, 400, 'Malformed JSON.'); return null; }
}

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
};

async function handleRequest(req, res) {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname || '/';
  const method = req.method || 'GET';

  if (method === 'GET' && STATIC_FILES[pathname]) {
    const entry = STATIC_FILES[pathname];
    const filePath = path.join(__dirname, entry.file);
    try {
      const data = fs.readFileSync(filePath);
      res.writeHead(200, { 'Content-Type': entry.type, 'Cache-Control': 'no-store' });
      res.end(data);
    } catch (_) {
      sendError(res, 404, 'Not found.');
    }
    return;
  }

  if (pathname.startsWith('/api/')) {
    if (method === 'GET' && pathname === '/api/state') {
      try {
        db.exec('BEGIN');
        let rows;
        try {
          rows = db.prepare('SELECT * FROM bookings ORDER BY seq ASC').all();
          db.exec('COMMIT');
        } catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
        sendJson(res, 200, { bookings: rows.map(rowToBooking) });
      } catch (_) { sendError(res, 500, 'Internal server error.'); }
      return;
    }
    if (method === 'GET' && pathname === '/api/availability') {
      const start = parsed.query.start;
      const end = parsed.query.end;
      const s = parseStrictDate(start);
      const e = parseStrictDate(end);
      if (!s || !e) { sendError(res, 400, 'Start and end must be real YYYY-MM-DD dates in 2026-2030.'); return; }
      const diff = dayDiff(s, e);
      if (diff < 1 || diff > 14) { sendError(res, 400, 'Range must be 1 to 14 days.'); return; }
      try {
        db.exec('BEGIN');
        let avail;
        try { avail = minAvailable(start, end); db.exec('COMMIT'); }
        catch (err) { try { db.exec('ROLLBACK'); } catch (_) {} throw err; }
        sendJson(res, 200, { available: avail });
      } catch (_) { sendError(res, 500, 'Internal server error.'); }
      return;
    }
    if (method === 'POST' && pathname === '/api/bookings') {
      const body = await parseJsonBody(req, res);
      if (body === null) return;
      if (body === null || typeof body !== 'object' || Array.isArray(body)) { sendError(res, 400, 'Request body must be an object.'); return; }
      if (typeof body.key !== 'string' || body.key.trim().length === 0) { sendError(res, 400, 'A nonempty key is required.'); return; }
      const key = body.key;
      const v = validateBookingPayload(body);
      if (v.error) { sendError(res, 400, v.error); return; }
      const canon = canonicalPayload(v);
      let bookingToReturn;
      let statusCode;
      try {
        db.exec('BEGIN IMMEDIATE');
        try {
          const existing = db.prepare('SELECT * FROM idempotency WHERE key = ?').get(key);
          if (existing) {
            if (existing.payload !== canon) {
              db.exec('ROLLBACK');
              sendError(res, 409, 'Key already used with a different payload.');
              return;
            }
            const cur = db.prepare('SELECT * FROM bookings WHERE id = ?').get(existing.booking_id);
            db.exec('COMMIT');
            if (!cur) { sendError(res, 404, 'Booking not found.'); return; }
            bookingToReturn = rowToBooking(cur);
            statusCode = 200;
          } else {
            if (!checkCapacity(v.start, v.end, v.items, null)) {
              db.exec('ROLLBACK');
              sendError(res, 409, 'Not enough stock available for the requested dates.');
              return;
            }
            const id = crypto.randomUUID();
            db.prepare('INSERT INTO bookings (id, customer, start_date, end_date, items, total, version, status) VALUES (?,?,?,?,?,?,?,?)')
              .run(id, v.customer, v.start, v.end, JSON.stringify(v.items), v.total, 1, 'booked');
            db.prepare('INSERT INTO idempotency (key, booking_id, payload) VALUES (?,?,?)').run(key, id, canon);
            db.exec('COMMIT');
            bookingToReturn = { id, customer: v.customer, start: v.start, end: v.end, items: v.items, total: v.total, version: 1, status: 'booked' };
            statusCode = 201;
          }
        } catch (e) {
          try { db.exec('ROLLBACK'); } catch (_) {}
          if (e && (e.code === 'SQLITE_BUSY' || /busy|locked/i.test(String(e.message || '')))) {
            sendError(res, 409, 'Database is busy, please retry.');
          } else {
            sendError(res, 500, 'Internal server error.');
          }
          return;
        }
      } catch (_) { sendError(res, 500, 'Internal server error.'); return; }
      sendJson(res, statusCode, bookingToReturn);
      return;
    }
    const putMatch = /^\/api\/bookings\/([^\/]+)$/.exec(pathname);
    if (method === 'PUT' && putMatch) {
      let id;
      try { id = decodeURIComponent(putMatch[1]); } catch (_) { sendError(res, 400, 'Invalid booking id.'); return; }
      const body = await parseJsonBody(req, res);
      if (body === null) return;
      if (body === null || typeof body !== 'object' || Array.isArray(body)) { sendError(res, 400, 'Request body must be an object.'); return; }
      if (!Number.isInteger(body.version)) { sendError(res, 400, 'Version must be an integer.'); return; }
      const v = validateBookingPayload(body);
      if (v.error) { sendError(res, 400, v.error); return; }
      try {
        db.exec('BEGIN IMMEDIATE');
        try {
          const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
          if (!row) { db.exec('ROLLBACK'); sendError(res, 404, 'Booking not found.'); return; }
          if (row.status !== 'booked') { db.exec('ROLLBACK'); sendError(res, 409, 'Only booked reservations can be edited.'); return; }
          if (row.version !== body.version) { db.exec('ROLLBACK'); sendError(res, 409, 'Stale version; refresh and try again.'); return; }
          if (!checkCapacity(v.start, v.end, v.items, id)) { db.exec('ROLLBACK'); sendError(res, 409, 'Not enough stock available for the requested dates.'); return; }
          const newVersion = row.version + 1;
          db.prepare('UPDATE bookings SET customer=?, start_date=?, end_date=?, items=?, total=?, version=? WHERE id=?')
            .run(v.customer, v.start, v.end, JSON.stringify(v.items), v.total, newVersion, id);
          db.exec('COMMIT');
          sendJson(res, 200, { id, customer: v.customer, start: v.start, end: v.end, items: v.items, total: v.total, version: newVersion, status: 'booked' });
        } catch (e) {
          try { db.exec('ROLLBACK'); } catch (_) {}
          sendError(res, 500, 'Internal server error.');
        }
      } catch (_) { sendError(res, 500, 'Internal server error.'); }
      return;
    }
    const statusMatch = /^\/api\/bookings\/([^\/]+)\/status$/.exec(pathname);
    if (method === 'POST' && statusMatch) {
      let id;
      try { id = decodeURIComponent(statusMatch[1]); } catch (_) { sendError(res, 400, 'Invalid booking id.'); return; }
      const body = await parseJsonBody(req, res);
      if (body === null) return;
      if (body === null || typeof body !== 'object' || Array.isArray(body)) { sendError(res, 400, 'Request body must be an object.'); return; }
      if (!Number.isInteger(body.version)) { sendError(res, 400, 'Version must be an integer.'); return; }
      if (typeof body.status !== 'string' || !VALID_STATUSES.has(body.status)) { sendError(res, 400, 'Status is invalid.'); return; }
      try {
        db.exec('BEGIN IMMEDIATE');
        try {
          const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
          if (!row) { db.exec('ROLLBACK'); sendError(res, 404, 'Booking not found.'); return; }
          if (!ALLOWED_TRANSITIONS[row.status].has(body.status)) { db.exec('ROLLBACK'); sendError(res, 409, 'Illegal status transition.'); return; }
          if (row.version !== body.version) { db.exec('ROLLBACK'); sendError(res, 409, 'Stale version; refresh and try again.'); return; }
          const newVersion = row.version + 1;
          db.prepare('UPDATE bookings SET status=?, version=? WHERE id=?').run(body.status, newVersion, id);
          db.exec('COMMIT');
          let items = {};
          try { items = sortedItems(JSON.parse(row.items)); } catch (_) {}
          sendJson(res, 200, { id: row.id, customer: row.customer, start: row.start_date, end: row.end_date, items, total: row.total, version: newVersion, status: body.status });
        } catch (e) {
          try { db.exec('ROLLBACK'); } catch (_) {}
          sendError(res, 500, 'Internal server error.');
        }
      } catch (_) { sendError(res, 500, 'Internal server error.'); }
      return;
    }
    // Unknown API route
    if (method === 'GET' || method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
      sendError(res, 404, 'Not found.');
      return;
    }
    sendError(res, 404, 'Not found.');
    return;
  }

  sendError(res, 404, 'Not found.');
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch(() => {
    try { if (!res.headersSent) sendError(res, 500, 'Internal server error.'); else res.end(); } catch (_) {}
  });
});
server.listen(PORT, '127.0.0.1');
