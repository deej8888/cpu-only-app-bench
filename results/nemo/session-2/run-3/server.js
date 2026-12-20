'use strict';

const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || 'tilt.sqlite';
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_YEAR = 2026;
const MAX_YEAR = 2030;
const MACHINE_IDS = ['A', 'B', 'C', 'D'];
const MACHINES = {
  A: { name: 'Orbit Rush', capacity: 2, base: 80 },
  B: { name: 'Neon Reef', capacity: 1, base: 100 },
  C: { name: 'Lucky Strike', capacity: 3, base: 60 },
  D: { name: 'Moon Rally', capacity: 1, base: 120 }
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function invalid(message) {
  return new HttpError(400, message);
}

function conflict(message) {
  return new HttpError(409, message);
}

function parseDate(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const timestamp = Date.UTC(year, month - 1, day);
  const date = new Date(timestamp);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return timestamp;
}

function dateFromTimestamp(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function validateDateRange(startValue, endValue) {
  const start = parseDate(startValue);
  const end = parseDate(endValue);
  if (start === null || end === null) {
    throw invalid('Use real YYYY-MM-DD dates from 2026 through 2030.');
  }
  const days = Math.round((end - start) / DAY_MS);
  if (days < 1 || days > 14) {
    throw invalid('A rental must be from 1 to 14 days, with the end date excluded.');
  }
  return { start, end, days };
}

function isWeekend(timestamp) {
  const day = new Date(timestamp).getUTCDay();
  return day === 0 || day === 6;
}

function calculateTotal(items, start, end) {
  let total = 0;
  for (let timestamp = start; timestamp < end; timestamp += DAY_MS) {
    const weekend = isWeekend(timestamp);
    for (const id of MACHINE_IDS) {
      const quantity = items[id];
      if (!quantity) continue;
      const base = MACHINES[id].base;
      total += quantity * (base + (weekend ? base / 4 : 0));
    }
  }
  if (!Number.isSafeInteger(total)) {
    throw invalid('The booking total is too large.');
  }
  return total;
}

function normalizeBookingPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw invalid('Send a booking payload as a JSON object.');
  }
  if (typeof payload.customer !== 'string') {
    throw invalid('Customer must be a string.');
  }
  const customer = payload.customer.trim();
  if (customer.length < 1 || customer.length > 60) {
    throw invalid('Customer must contain between 1 and 60 characters.');
  }
  const range = validateDateRange(payload.start, payload.end);
  if (!payload.items || typeof payload.items !== 'object' || Array.isArray(payload.items)) {
    throw invalid('Items must be a nonempty object of machine quantities.');
  }
  const suppliedIds = Object.keys(payload.items);
  if (suppliedIds.length === 0) {
    throw invalid('Choose at least one machine.');
  }
  for (const id of suppliedIds) {
    if (!MACHINE_IDS.includes(id)) {
      throw invalid(`Unknown machine ID: ${id}.`);
    }
    const quantity = payload.items[id];
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw invalid(`Quantity for ${id} must be a positive integer.`);
    }
  }
  const items = {};
  for (const id of MACHINE_IDS) {
    if (Object.prototype.hasOwnProperty.call(payload.items, id)) {
      items[id] = payload.items[id];
    }
  }
  return {
    customer,
    start: payload.start,
    end: payload.end,
    items,
    startTimestamp: range.start,
    endTimestamp: range.end,
    days: range.days
  };
}

function canonicalPayload(normalized) {
  return JSON.stringify({
    customer: normalized.customer,
    start: normalized.start,
    end: normalized.end,
    items: normalized.items
  });
}

function makeId() {
  return crypto.randomUUID();
}

if (DB_PATH !== ':memory:') {
  const directory = path.dirname(DB_PATH);
  if (directory && directory !== '.') fs.mkdirSync(directory, { recursive: true });
}

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 15000');
db.exec('PRAGMA foreign_keys = ON');
try {
  db.exec('PRAGMA journal_mode = WAL');
} catch (error) {
  // A concurrent initializer may hold the lock; rollback-journal mode still works.
  if (!String(error && error.message).includes('busy') && !String(error && error.message).includes('locked')) {
    throw error;
  }
}
db.exec('PRAGMA synchronous = NORMAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY,
    customer TEXT NOT NULL,
    start TEXT NOT NULL,
    end TEXT NOT NULL,
    items TEXT NOT NULL,
    total INTEGER NOT NULL,
    version INTEGER NOT NULL,
    status TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS booking_keys (
    request_key TEXT PRIMARY KEY,
    normalized_payload TEXT NOT NULL,
    booking_id TEXT NOT NULL REFERENCES bookings(id)
  );
  CREATE INDEX IF NOT EXISTS bookings_status_idx ON bookings(status);
`);

const selectBookingStatement = db.prepare(`
  SELECT id, customer, start, end, items, total, version, status
  FROM bookings WHERE id = ?
`);
const selectAllStatement = db.prepare(`
  SELECT id, customer, start, end, items, total, version, status
  FROM bookings ORDER BY rowid
`);
const selectKeyStatement = db.prepare(`
  SELECT normalized_payload, booking_id FROM booking_keys WHERE request_key = ?
`);

function bookingFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    customer: row.customer,
    start: row.start,
    end: row.end,
    items: JSON.parse(row.items),
    total: row.total,
    version: row.version,
    status: row.status
  };
}

function getBooking(id) {
  return bookingFromRow(selectBookingStatement.get(id));
}

function getAllBookings() {
  return selectAllStatement.all().map(bookingFromRow);
}

function transaction(work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch (_) {
      // Preserve the original error if the transaction has already ended.
    }
    throw error;
  }
}

function activeBookings(excludeId) {
  return getAllBookings().filter((booking) => {
    if (booking.id === excludeId) return false;
    return booking.status === 'booked' || booking.status === 'out';
  });
}

function assertCapacity(normalized, excludeId) {
  const existing = activeBookings(excludeId);
  for (let timestamp = normalized.startTimestamp; timestamp < normalized.endTimestamp; timestamp += DAY_MS) {
    const day = dateFromTimestamp(timestamp);
    for (const id of MACHINE_IDS) {
      const requested = normalized.items[id] || 0;
      if (!requested) continue;
      let used = 0;
      for (const booking of existing) {
        if (booking.start <= day && day < booking.end && booking.items[id]) {
          used += booking.items[id];
        }
      }
      if (used + requested > MACHINES[id].capacity) {
        throw conflict(`${MACHINES[id].name} has only ${MACHINES[id].capacity - used} unit(s) free on ${day}.`);
      }
    }
  }
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(body);
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    let tooLarge = false;
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      if (tooLarge) return;
      body += chunk;
      if (body.length > 1024 * 1024) tooLarge = true;
    });
    request.on('end', () => {
      if (tooLarge) {
        reject(invalid('Request body is too large.'));
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (_) {
        reject(invalid('Malformed JSON.'));
      }
    });
    request.on('error', reject);
    request.on('aborted', () => reject(invalid('Request was interrupted.')));
  });
}

function requireObject(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw invalid('Send a JSON object.');
  }
  return body;
}

function requireVersion(body) {
  if (!Number.isInteger(body.version)) {
    throw invalid('Version must be an integer.');
  }
  return body.version;
}

function createBooking(body) {
  requireObject(body);
  if (typeof body.key !== 'string' || body.key.trim().length === 0) {
    throw invalid('A nonempty booking key is required.');
  }
  const normalized = normalizeBookingPayload(body);
  const canonical = canonicalPayload(normalized);
  return transaction(() => {
    const existingKey = selectKeyStatement.get(body.key);
    if (existingKey) {
      if (existingKey.normalized_payload !== canonical) {
        throw conflict('This booking key was already used for a different request.');
      }
      const current = getBooking(existingKey.booking_id);
      if (!current) throw conflict('The booking for this key is no longer available.');
      return { status: 200, booking: current };
    }
    assertCapacity(normalized);
    normalized.total = calculateTotal(normalized.items, normalized.startTimestamp, normalized.endTimestamp);
    const id = makeId();
    const itemsJson = JSON.stringify(normalized.items);
    db.prepare(`
      INSERT INTO bookings (id, customer, start, end, items, total, version, status)
      VALUES (?, ?, ?, ?, ?, ?, 1, 'booked')
    `).run(id, normalized.customer, normalized.start, normalized.end, itemsJson, normalized.total);
    db.prepare(`
      INSERT INTO booking_keys (request_key, normalized_payload, booking_id)
      VALUES (?, ?, ?)
    `).run(body.key, canonical, id);
    return { status: 201, booking: getBooking(id) };
  });
}

function updateBooking(id, body) {
  requireObject(body);
  const version = requireVersion(body);
  const normalized = normalizeBookingPayload(body);
  return transaction(() => {
    const current = getBooking(id);
    if (!current) throw new HttpError(404, 'Booking not found.');
    if (current.status !== 'booked') throw conflict('Only booked reservations can be edited.');
    if (current.version !== version) throw conflict('This booking was changed elsewhere; reload and try again.');
    assertCapacity(normalized, id);
    normalized.total = calculateTotal(normalized.items, normalized.startTimestamp, normalized.endTimestamp);
    db.prepare(`
      UPDATE bookings
      SET customer = ?, start = ?, end = ?, items = ?, total = ?, version = version + 1
      WHERE id = ?
    `).run(normalized.customer, normalized.start, normalized.end, JSON.stringify(normalized.items), normalized.total, id);
    return { status: 200, booking: getBooking(id) };
  });
}

function changeStatus(id, body) {
  requireObject(body);
  const version = requireVersion(body);
  if (typeof body.status !== 'string' || !['booked', 'out', 'cancelled', 'returned'].includes(body.status)) {
    throw invalid('Status must be booked, out, cancelled, or returned.');
  }
  return transaction(() => {
    const current = getBooking(id);
    if (!current) throw new HttpError(404, 'Booking not found.');
    if (current.version !== version) throw conflict('This booking was changed elsewhere; reload and try again.');
    const allowed = (
      (current.status === 'booked' && (body.status === 'out' || body.status === 'cancelled')) ||
      (current.status === 'out' && body.status === 'returned')
    );
    if (!allowed) throw conflict(`Cannot change ${current.status} to ${body.status}.`);
    db.prepare(`
      UPDATE bookings SET status = ?, version = version + 1 WHERE id = ?
    `).run(body.status, id);
    return { status: 200, booking: getBooking(id) };
  });
}

function availability(searchParams) {
  const startValue = searchParams.get('start');
  const endValue = searchParams.get('end');
  const range = validateDateRange(startValue, endValue);
  const existing = activeBookings();
  const available = {};
  for (const id of MACHINE_IDS) {
    let minimum = MACHINES[id].capacity;
    for (let timestamp = range.start; timestamp < range.end; timestamp += DAY_MS) {
      const day = dateFromTimestamp(timestamp);
      let used = 0;
      for (const booking of existing) {
        if (booking.start <= day && day < booking.end && booking.items[id]) {
          used += booking.items[id];
        }
      }
      minimum = Math.min(minimum, MACHINES[id].capacity - used);
    }
    available[id] = minimum;
  }
  return available;
}

const staticFiles = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'application/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' }
};

function serveStatic(response, pathname) {
  const entry = staticFiles[pathname];
  if (!entry) return false;
  let contents;
  try {
    contents = fs.readFileSync(path.join(__dirname, entry.file));
  } catch (_) {
    sendJson(response, 404, { error: 'Resource not found.' });
    return true;
  }
  response.writeHead(200, {
    'Content-Type': entry.type,
    'Content-Length': contents.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(contents);
  return true;
}

async function handleRequest(request, response) {
  const requestUrl = new URL(request.url, 'http://127.0.0.1');
  const pathname = requestUrl.pathname;
  const method = request.method || 'GET';

  if (method === 'GET' && pathname === '/api/state') {
    sendJson(response, 200, { bookings: getAllBookings() });
    return;
  }
  if (method === 'GET' && pathname === '/api/availability') {
    sendJson(response, 200, { available: availability(requestUrl.searchParams) });
    return;
  }
  if (method === 'POST' && pathname === '/api/bookings') {
    const body = await readJson(request);
    const result = createBooking(body);
    sendJson(response, result.status, result.booking);
    return;
  }

  const statusMatch = /^\/api\/bookings\/([^/]+)\/status$/.exec(pathname);
  if (statusMatch && method === 'POST') {
    let id;
    try {
      id = decodeURIComponent(statusMatch[1]);
    } catch (_) {
      throw new HttpError(404, 'Booking not found.');
    }
    const body = await readJson(request);
    const result = changeStatus(id, body);
    sendJson(response, result.status, result.booking);
    return;
  }

  const bookingMatch = /^\/api\/bookings\/([^/]+)$/.exec(pathname);
  if (bookingMatch && method === 'PUT') {
    let id;
    try {
      id = decodeURIComponent(bookingMatch[1]);
    } catch (_) {
      throw new HttpError(404, 'Booking not found.');
    }
    const body = await readJson(request);
    const result = updateBooking(id, body);
    sendJson(response, result.status, result.booking);
    return;
  }

  if ((method === 'GET' || method === 'HEAD') && serveStatic(response, pathname)) return;
  throw new HttpError(404, 'Resource not found.');
}

const server = http.createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    if (response.headersSent) {
      response.end();
      return;
    }
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof HttpError ? error.message : 'The server could not complete that request.';
    if (status === 500) console.error(error);
    sendJson(response, status, { error: message });
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Tilt Rentals listening on http://127.0.0.1:${PORT}`);
});

server.on('close', () => {
  try {
    db.close();
  } catch (_) {
    // The process is already shutting down.
  }
});
