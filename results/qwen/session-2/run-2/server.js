'use strict';

/* Tilt Rentals — pinball machine rental desk backend.
 * Node >= 22 (CommonJS). Uses only node built-ins: http, sqlite, path, url, crypto, fs.
 */

const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { randomBytes, createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || 'tilt.sqlite';
const ROOT = __dirname;

const MACHINES = {
  A: { name: 'Orbit Rush', capacity: 2, rate: 80 },
  B: { name: 'Neon Reef', capacity: 1, rate: 100 },
  C: { name: 'Lucky Strike', capacity: 3, rate: 60 },
  D: { name: 'Moon Rally', capacity: 1, rate: 120 },
};
const MACHINE_IDS = Object.keys(MACHINES);
const DAY_MS = 86400000;
const MAX_BODY = 64 * 1024;

/* ---------------------------------------------------------------- database */

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA busy_timeout = 5000');
db.exec(`
CREATE TABLE IF NOT EXISTS bookings (
  id       TEXT PRIMARY KEY,
  customer TEXT NOT NULL,
  start    TEXT NOT NULL,
  end      TEXT NOT NULL,
  items    TEXT NOT NULL,
  total    INTEGER NOT NULL,
  version  INTEGER NOT NULL,
  status   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS idem_keys (
  key        TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL,
  hash       TEXT NOT NULL
);
`);

class HttpError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function bad(message) { return new HttpError(400, message); }
function conflict(message) { return new HttpError(409, message); }
function notFound(message) { return new HttpError(404, message); }

/* Run fn inside an IMMEDIATE transaction so concurrent processes serialize
 * writes and cannot lose updates. Any throw rolls the whole thing back. */
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* already gone */ }
    throw err;
  }
}

/* ------------------------------------------------------------------ dates */

function parseDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const ms = Date.UTC(y, m - 1, d);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (y < 2026 || y > 2030) return null;
  return ms;
}

function fmtDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function isWeekend(ms) {
  const w = new Date(ms).getUTCDay();
  return w === 0 || w === 6;
}

/* --------------------------------------------------------------- pricing */

function computeTotal(items, startMs, endMs) {
  let total = 0;
  for (let t = startMs; t < endMs; t += DAY_MS) {
    const wknd = isWeekend(t);
    for (const id of MACHINE_IDS) {
      const qty = items[id] || 0;
      if (!qty) continue;
      let amount = MACHINES[id].rate * qty;
      if (wknd) amount += Math.round(amount * 0.25);
      total += amount;
    }
  }
  return total;
}

/* ------------------------------------------------------------- validation */

function validateBookingFields(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw bad('Request body must be a JSON object.');
  }
  const customer = typeof body.customer === 'string' ? body.customer.trim() : '';
  if (customer.length < 1 || customer.length > 60) {
    throw bad('customer must be a string of 1-60 characters after trimming.');
  }
  const startMs = parseDate(body.start);
  const endMs = parseDate(body.end);
  if (startMs === null || endMs === null) {
    throw bad('start and end must be real dates in YYYY-MM-DD format, years 2026-2030.');
  }
  const days = (endMs - startMs) / DAY_MS;
  if (days < 1 || days > 14) {
    throw bad('Rental length must be between 1 and 14 days (start included, end excluded).');
  }
  const raw = body.items;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw bad('items must be a nonempty object of machine id to quantity.');
  }
  const items = {};
  for (const [id, qty] of Object.entries(raw)) {
    if (!Object.prototype.hasOwnProperty.call(MACHINES, id)) {
      throw bad(`Unknown machine id "${id}".`);
    }
    if (!Number.isInteger(qty) || qty <= 0) {
      throw bad(`Quantity for ${id} must be a positive integer.`);
    }
    items[id] = qty;
  }
  if (Object.keys(items).length === 0) {
    throw bad('items must not be empty.');
  }
  return { customer, start: fmtDate(startMs), end: fmtDate(endMs), items, startMs, endMs };
}

/* --------------------------------------------------------------- capacity */

function activeBookings() {
  return db
    .prepare("SELECT id, start, end, items FROM bookings WHERE status IN ('booked','out')")
    .all()
    .map((r) => ({ id: r.id, start: r.start, end: r.end, items: JSON.parse(r.items) }));
}

function findCapacityConflict(items, startMs, endMs, excludeId) {
  const active = activeBookings();
  for (let t = startMs; t < endMs; t += DAY_MS) {
    const day = fmtDate(t);
    for (const id of MACHINE_IDS) {
      const want = items[id] || 0;
      if (!want) continue;
      let used = 0;
      for (const b of active) {
        if (excludeId && b.id === excludeId) continue;
        if (b.start <= day && day < b.end) used += b.items[id] || 0;
      }
      if (used + want > MACHINES[id].capacity) {
        throw conflict(
          `Not enough ${MACHINES[id].name} (${id}) on ${day}: ` +
          `${used} of ${MACHINES[id].capacity} already reserved.`
        );
      }
    }
  }
}

/* ------------------------------------------------------------- idempotency */

function payloadHash(b) {
  const items = {};
  for (const id of MACHINE_IDS.slice().sort()) {
    if (b.items[id] !== undefined) items[id] = b.items[id];
  }
  return createHash('sha256')
    .update(JSON.stringify({ customer: b.customer, start: b.start, end: b.end, items }))
    .digest('hex');
}

/* ------------------------------------------------------------------ rows */

function rowToBooking(row) {
  return {
    id: row.id,
    customer: row.customer,
    start: row.start,
    end: row.end,
    items: JSON.parse(row.items),
    total: row.total,
    version: row.version,
    status: row.status,
  };
}

function getBooking(id) {
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  return row ? rowToBooking(row) : null;
}

function newId() {
  return randomBytes(9).toString('base64url');
}

/* -------------------------------------------------------------- handlers */

function handleState() {
  const rows = db.prepare('SELECT * FROM bookings ORDER BY start ASC, id ASC').all();
  return { bookings: rows.map(rowToBooking) };
}

function handleAvailability(query) {
  const startMs = parseDate(query.get('start'));
  const endMs = parseDate(query.get('end'));
  if (startMs === null || endMs === null) {
    throw bad('start and end must be real dates in YYYY-MM-DD format, years 2026-2030.');
  }
  if ((endMs - startMs) / DAY_MS < 1 || (endMs - startMs) / DAY_MS > 14) {
    throw bad('Range must be between 1 and 14 days.');
  }
  const available = {};
  for (const id of MACHINE_IDS) available[id] = MACHINES[id].capacity;
  const active = activeBookings();
  for (let t = startMs; t < endMs; t += DAY_MS) {
    const day = fmtDate(t);
    for (const id of MACHINE_IDS) {
      let used = 0;
      for (const b of active) {
        if (b.start <= day && day < b.end) used += b.items[id] || 0;
      }
      const free = MACHINES[id].capacity - used;
      if (free < available[id]) available[id] = free;
    }
  }
  return { available };
}

function handleCreate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw bad('Request body must be a JSON object.');
  }
  const key = typeof body.key === 'string' ? body.key.trim() : '';
  if (key.length < 1) {
    throw bad('A nonempty "key" field is required for idempotent creation.');
  }
  const b = validateBookingFields(body);
  const hash = payloadHash(b);

  return tx(() => {
    const existing = db.prepare('SELECT booking_id, hash FROM idem_keys WHERE key = ?').get(key);
    if (existing) {
      if (existing.hash !== hash) {
        throw conflict('This key was already used with a different booking payload.');
      }
      const current = getBooking(existing.booking_id);
      if (!current) throw notFound('Original booking no longer exists.');
      return { status: 200, body: current };
    }
    findCapacityConflict(b.items, b.startMs, b.endMs, null);
    const id = newId();
    const total = computeTotal(b.items, b.startMs, b.endMs);
    db.prepare(
      'INSERT INTO bookings (id, customer, start, end, items, total, version, status) VALUES (?,?,?,?,?,?,?,?)'
    ).run(id, b.customer, b.start, b.end, JSON.stringify(b.items), total, 1, 'booked');
    db.prepare('INSERT INTO idem_keys (key, booking_id, hash) VALUES (?,?,?)').run(key, id, hash);
    return { status: 201, body: getBooking(id) };
  });
}

function handleUpdate(id, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw bad('Request body must be a JSON object.');
  }
  const version = body.version;
  if (!Number.isInteger(version)) {
    throw bad('version must be an integer.');
  }
  const b = validateBookingFields(body);

  return tx(() => {
    const current = getBooking(id);
    if (!current) throw notFound('Booking not found.');
    if (current.status !== 'booked') {
      throw conflict(`Only "booked" bookings can be edited; this one is "${current.status}".`);
    }
    if (current.version !== version) {
      throw conflict(`Stale version: booking is at version ${current.version}, you sent ${version}.`);
    }
    findCapacityConflict(b.items, b.startMs, b.endMs, id);
    const total = computeTotal(b.items, b.startMs, b.endMs);
    const changed = db.prepare(
      'UPDATE bookings SET customer=?, start=?, end=?, items=?, total=?, version=version+1 WHERE id=? AND version=?'
    ).run(b.customer, b.start, b.end, JSON.stringify(b.items), total, id, version);
    if (changed.changes !== 1) throw conflict('Concurrent modification; reload and retry.');
    return { status: 200, body: getBooking(id) };
  });
}

const TRANSITIONS = {
  booked: { out: true, cancelled: true },
  out: { returned: true },
  returned: {},
  cancelled: {},
};

function handleStatus(id, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw bad('Request body must be a JSON object.');
  }
  const version = body.version;
  if (!Number.isInteger(version)) {
    throw bad('version must be an integer.');
  }
  const status = body.status;
  if (typeof status !== 'string' || !Object.prototype.hasOwnProperty.call(TRANSITIONS, status)) {
    throw bad('status must be one of: out, returned, cancelled.');
  }

  return tx(() => {
    const current = getBooking(id);
    if (!current) throw notFound('Booking not found.');
    if (current.version !== version) {
      throw conflict(`Stale version: booking is at version ${current.version}, you sent ${version}.`);
    }
    if (!TRANSITIONS[current.status][status]) {
      throw conflict(`Illegal transition: cannot move a "${current.status}" booking to "${status}".`);
    }
    const changed = db.prepare(
      'UPDATE bookings SET status=?, version=version+1 WHERE id=? AND version=?'
    ).run(status, id, version);
    if (changed.changes !== 1) throw conflict('Concurrent modification; reload and retry.');
    return { status: 200, body: getBooking(id) };
  });
}

/* ------------------------------------------------------------ static files */

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

function serveStatic(req, res, pathname) {
  const entry = STATIC[pathname];
  if (!entry) {
    sendJson(res, 404, { error: 'Not found.' });
    return;
  }
  try {
    const data = fs.readFileSync(path.join(ROOT, entry[0]));
    res.writeHead(200, {
      'Content-Type': entry[1],
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') res.end();
    else res.end(data);
  } catch (_) {
    sendJson(res, 404, { error: 'Not found.' });
  }
}

/* ------------------------------------------------------------------ http */

function sendJson(res, code, obj) {
  const buf = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
  });
  res.end(buf);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(bad('Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function parseJsonBody(req) {
  const text = await readBody(req);
  if (!text.trim()) throw bad('Request body must be valid JSON.');
  try {
    return JSON.parse(text);
  } catch (_) {
    throw bad('Malformed JSON in request body.');
  }
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${HOST}:${PORT}`);
  } catch (_) {
    sendJson(res, 400, { error: 'Malformed request URL.' });
    return;
  }
  const pathname = url.pathname;
  const method = req.method;

  try {
    if (pathname === '/api/state' && method === 'GET') {
      sendJson(res, 200, handleState());
      return;
    }
    if (pathname === '/api/availability' && method === 'GET') {
      sendJson(res, 200, handleAvailability(url.searchParams));
      return;
    }
    if (pathname === '/api/bookings' && method === 'POST') {
      const body = await parseJsonBody(req);
      const out = handleCreate(body);
      sendJson(res, out.status, out.body);
      return;
    }
    const statusMatch = pathname.match(/^\/api\/bookings\/([A-Za-z0-9_-]+)\/status$/);
    if (statusMatch && method === 'POST') {
      const body = await parseJsonBody(req);
      const out = handleStatus(statusMatch[1], body);
      sendJson(res, out.status, out.body);
      return;
    }
    const bookingMatch = pathname.match(/^\/api\/bookings\/([A-Za-z0-9_-]+)$/);
    if (bookingMatch) {
      const id = bookingMatch[1];
      if (method === 'PUT') {
        const body = await parseJsonBody(req);
        const out = handleUpdate(id, body);
        sendJson(res, out.status, out.body);
        return;
      }
    }
    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Not found.' });
      return;
    }
    if (method === 'GET' || method === 'HEAD') {
      serveStatic(req, res, pathname);
      return;
    }
    sendJson(res, 404, { error: 'Not found.' });
  } catch (err) {
    if (err instanceof HttpError) {
      sendJson(res, err.code, { error: err.message });
    } else {
      console.error('Unhandled server error:', err);
      sendJson(res, 500, { error: 'Internal server error.' });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Tilt Rentals running at http://${HOST}:${PORT} (db: ${DB_PATH})`);
});