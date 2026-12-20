'use strict';

const MACHINES = [
  { id: 'A', name: 'Orbit Rush', capacity: 2, base: 80 },
  { id: 'B', name: 'Neon Reef', capacity: 1, base: 100 },
  { id: 'C', name: 'Lucky Strike', capacity: 3, base: 60 },
  { id: 'D', name: 'Moon Rally', capacity: 1, base: 120 },
];
const MACHINE_MAP = {};
for (const m of MACHINES) MACHINE_MAP[m.id] = m;

let bookings = [];
let editingId = null;
let editingVersion = null;
let sending = false;
let currentKey = null;
let currentKeySig = null;

const $ = (id) => document.getElementById(id);
const form = $('booking-form');
const customerEl = $('customer');
const startEl = $('start');
const endEl = $('end');
const quoteEl = $('quote');
const submitBtn = $('submit');
const discardBtn = $('discard');
const errorEl = $('error');
const refreshBtn = $('refresh');
const revenueEl = $('revenue');
const searchEl = $('search');
const filterEl = $('filter');
const loadingEl = $('loading');
const emptyEl = $('empty');
const bookingsEl = $('bookings');
const calendarEl = $('calendar');
const calendarEmptyEl = $('calendar-empty');
const editingNoteEl = $('editing-note');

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
  if (!s || !e) return [];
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
function computeQuote(startStr, endStr, items) {
  const s = parseStrictDate(startStr);
  const e = parseStrictDate(endStr);
  if (!s || !e) return 0;
  const diff = dayDiff(s, e);
  if (diff < 1 || diff > 14) return 0;
  const days = enumerateDays(startStr, endStr);
  let total = 0;
  for (const day of days) {
    const weekend = (day.dow === 0 || day.dow === 6);
    for (const id of Object.keys(items)) {
      const perDay = weekend ? Math.round(MACHINE_MAP[id].base * 5 / 4) : MACHINE_MAP[id].base;
      total += perDay * items[id];
    }
  }
  return total;
}
function readItems() {
  const items = {};
  for (const m of MACHINES) {
    const raw = $('qty-' + m.id).value;
    if (raw === '' || raw === null) continue;
    const n = Number(raw);
    if (Number.isInteger(n) && n > 0) items[m.id] = n;
  }
  return items;
}
function formSignature() {
  return JSON.stringify({
    customer: customerEl.value.trim(),
    start: startEl.value,
    end: endEl.value,
    items: readItems(),
  });
}
function showError(msg) {
  errorEl.textContent = msg || 'Something went wrong. Please try again.';
  errorEl.hidden = false;
}
function hideError() {
  errorEl.textContent = '';
  errorEl.hidden = true;
}
function updateQuote() {
  quoteEl.textContent = '$' + computeQuote(startEl.value, endEl.value, readItems());
}
function makeKey() {
  return 'key-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12) + '-' + Math.random().toString(36).slice(2, 8);
}
function resetCustomerAndQuantities() {
  customerEl.value = '';
  for (const m of MACHINES) $('qty-' + m.id).value = '0';
  updateQuote();
}
function exitEdit() {
  editingId = null;
  editingVersion = null;
  submitBtn.textContent = 'Book rental';
  if (discardBtn) discardBtn.hidden = true;
  if (editingNoteEl) editingNoteEl.hidden = true;
}
function enterEdit(booking) {
  editingId = booking.id;
  editingVersion = booking.version;
  customerEl.value = booking.customer;
  startEl.value = booking.start;
  endEl.value = booking.end;
  for (const m of MACHINES) {
    $('qty-' + m.id).value = booking.items[m.id] ? String(booking.items[m.id]) : '0';
  }
  submitBtn.textContent = 'Save changes';
  if (discardBtn) discardBtn.hidden = false;
  if (editingNoteEl) editingNoteEl.hidden = false;
  hideError();
  updateQuote();
  renderCalendar();
  if (form && form.scrollIntoView) form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderRevenue() {
  let sum = 0;
  for (const b of bookings) {
    if (b.status !== 'cancelled') sum += b.total;
  }
  revenueEl.textContent = '$' + sum;
}

function renderCalendar() {
  const s = parseStrictDate(startEl.value);
  if (!s) {
    calendarEl.innerHTML = '';
    calendarEl.hidden = true;
    calendarEmptyEl.hidden = false;
    return;
  }
  calendarEmptyEl.hidden = true;
  calendarEl.hidden = false;
  // Build 7 days starting at #start, in-range (2026-2030) days only.
  const days = [];
  let cur = new Date(s.date.getTime());
  for (let i = 0; i < 7; i++) {
    const y = cur.getUTCFullYear();
    const mo = String(cur.getUTCMonth() + 1).padStart(2, '0');
    const d = String(cur.getUTCDate()).padStart(2, '0');
    const str = `${y}-${mo}-${d}`;
    if (y >= 2026 && y <= 2030) days.push({ str, dow: cur.getUTCDay(), date: new Date(cur.getTime()) });
    cur = new Date(cur.getTime() + 86400000);
  }
  const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  // Clear table safely.
  while (calendarEl.firstChild) calendarEl.removeChild(calendarEl.firstChild);
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  const firstTh = document.createElement('th');
  firstTh.textContent = 'Machine';
  firstTh.scope = 'col';
  headRow.appendChild(firstTh);
  for (const day of days) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = weekdayNames[day.dow] + ' ' + day.str;
    if (day.dow === 0 || day.dow === 6) th.classList.add('weekend');
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  calendarEl.appendChild(thead);
  const tbody = document.createElement('tbody');
  for (const m of MACHINES) {
    const tr = document.createElement('tr');
    const labelTd = document.createElement('td');
    labelTd.className = 'machine-label';
    const strong = document.createElement('strong');
    strong.textContent = m.id + ' — ' + m.name;
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = 'Cap ' + m.capacity + ' · $' + m.base + '/day';
    labelTd.appendChild(strong);
    labelTd.appendChild(document.createElement('br'));
    labelTd.appendChild(meta);
    tr.appendChild(labelTd);
    for (const day of days) {
      let used = 0;
      for (const b of bookings) {
        if (b.status === 'booked' || b.status === 'out') {
          if (day.str >= b.start && day.str < b.end && b.items[m.id]) used += b.items[m.id];
        }
      }
      const free = m.capacity - used;
      const td = document.createElement('td');
      td.setAttribute('data-day', day.str);
      td.setAttribute('data-machine', m.id);
      td.className = 'free-count' + ((day.dow === 0 || day.dow === 6) ? ' weekend' : '') + (free <= 0 ? ' none' : '');
      td.textContent = String(free);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  calendarEl.appendChild(tbody);
}

function statusLabel(status) {
  if (status === 'booked') return 'Booked';
  if (status === 'out') return 'Out';
  if (status === 'returned') return 'Returned';
  if (status === 'cancelled') return 'Cancelled';
  return status;
}

function renderBookings() {
  const q = searchEl.value.toLowerCase();
  const f = filterEl.value || 'all';
  const filtered = bookings.filter((b) => {
    if (f !== 'all' && b.status !== f) return false;
    if (q && !String(b.customer).toLowerCase().includes(q)) return false;
    return true;
  });
  while (bookingsEl.firstChild) bookingsEl.removeChild(bookingsEl.firstChild);
  if (bookings.length === 0) {
    emptyEl.textContent = 'No bookings yet. Book your first rental above — it will appear here and on the calendar.';
    emptyEl.hidden = false;
  } else if (filtered.length === 0) {
    emptyEl.textContent = 'No bookings match the current search or filter. Try a different search or status.';
    emptyEl.hidden = false;
  } else {
    emptyEl.hidden = true;
  }
  for (const b of filtered) {
    const card = document.createElement('article');
    card.className = 'booking-card';
    card.setAttribute('data-booking', b.id);

    const head = document.createElement('div');
    head.className = 'booking-head';
    const cust = document.createElement('strong');
    cust.className = 'booking-customer';
    cust.textContent = b.customer;
    const status = document.createElement('span');
    status.className = 'status status-' + b.status;
    status.textContent = statusLabel(b.status);
    head.appendChild(cust);
    head.appendChild(status);
    card.appendChild(head);

    const dates = document.createElement('p');
    dates.className = 'booking-dates';
    const diff = (() => {
      const s = parseStrictDate(b.start);
      const e = parseStrictDate(b.end);
      return s && e ? dayDiff(s, e) : null;
    })();
    dates.textContent = b.start + ' to ' + b.end + (diff !== null ? ' (' + diff + ' day' + (diff === 1 ? '' : 's') + ')' : '');
    card.appendChild(dates);

    const details = document.createElement('p');
    details.className = 'booking-items';
    const parts = [];
    for (const m of MACHINES) {
      if (b.items[m.id]) parts.push(m.id + ' ' + m.name + ' × ' + b.items[m.id]);
    }
    details.textContent = parts.join(', ');
    card.appendChild(details);

    const meta = document.createElement('p');
    meta.className = 'booking-meta';
    meta.textContent = 'Total: $' + b.total + ' · Version ' + b.version;
    card.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'booking-actions';
    const makeBtn = (action, label) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-action', action);
      btn.textContent = label;
      actions.appendChild(btn);
      return btn;
    };
    if (b.status === 'booked') {
      makeBtn('edit', 'Edit');
      makeBtn('out', 'Mark out');
      makeBtn('cancelled', 'Cancel');
    } else if (b.status === 'out') {
      makeBtn('returned', 'Mark returned');
    }
    if (actions.firstChild) card.appendChild(actions);
    bookingsEl.appendChild(card);
  }
}

async function loadState() {
  try {
    const res = await fetch('/api/state');
    if (!res.ok) {
      let msg = 'Could not load bookings.';
      try { const j = await res.json(); if (j && j.error) msg = j.error; } catch (_) {}
      loadingEl.hidden = true;
      showError(msg);
      return;
    }
    const data = await res.json();
    bookings = Array.isArray(data.bookings) ? data.bookings : [];
    loadingEl.hidden = true;
    renderRevenue();
    renderBookings();
    renderCalendar();
  } catch (_) {
    loadingEl.hidden = true;
    showError('Could not reach the server. Check the connection and use Refresh to try again.');
  }
}

async function readErrorResponse(res) {
  try {
    const j = await res.json();
    if (j && typeof j.error === 'string' && j.error) return j.error;
  } catch (_) {}
  return 'Request failed (' + res.status + '). Please try again.';
}

form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (sending) return;
  const customer = customerEl.value.trim();
  if (customer.length < 1 || customer.length > 60) {
    showError('Please enter a customer name between 1 and 60 characters.');
    return;
  }
  const s = parseStrictDate(startEl.value);
  const e = parseStrictDate(endEl.value);
  if (!s || !e) {
    showError('Please choose real start and end dates between 2026 and 2030.');
    return;
  }
  const diff = dayDiff(s, e);
  if (diff < 1 || diff > 14) {
    showError('Rental must be 1 to 14 days, with the end date after the start date.');
    return;
  }
  const items = readItems();
  if (Object.keys(items).length === 0) {
    showError('Choose at least one machine quantity above zero.');
    return;
  }
  hideError();
  sending = true;
  submitBtn.disabled = true;
  try {
    if (editingId) {
      const res = await fetch('/api/bookings/' + encodeURIComponent(editingId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer, start: startEl.value, end: endEl.value, items, version: editingVersion }),
      });
      if (!res.ok) {
        showError(await readErrorResponse(res));
        return;
      }
      // Success: exit edit, reset customer and quantities, refresh views.
      exitEdit();
      currentKey = null;
      currentKeySig = null;
      resetCustomerAndQuantities();
      await loadState();
    } else {
      const sig = formSignature();
      if (!currentKey || currentKeySig !== sig) {
        currentKey = makeKey();
        currentKeySig = sig;
      }
      const res = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer, start: startEl.value, end: endEl.value, items, key: currentKey }),
      });
      if (!res.ok) {
        showError(await readErrorResponse(res));
        return;
      }
      currentKey = null;
      currentKeySig = null;
      resetCustomerAndQuantities();
      await loadState();
    }
  } catch (_) {
    showError('Could not reach the server. Your entries are kept — try submitting again.');
  } finally {
    sending = false;
    submitBtn.disabled = false;
  }
});

discardBtn.addEventListener('click', () => {
  exitEdit();
  hideError();
  resetCustomerAndQuantities();
});

refreshBtn.addEventListener('click', async () => {
  await loadState();
});

bookingsEl.addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-action]');
  if (!btn) return;
  const card = ev.target.closest('[data-booking]');
  if (!card) return;
  const id = card.getAttribute('data-booking');
  const action = btn.getAttribute('data-action');
  const booking = bookings.find((b) => b.id === id);
  if (!booking) return;
  if (action === 'edit') {
    enterEdit(booking);
    return;
  }
  if (action === 'out' || action === 'cancelled' || action === 'returned') {
    hideError();
    try {
      const res = await fetch('/api/bookings/' + encodeURIComponent(id) + '/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: booking.version, status: action }),
      });
      if (!res.ok) {
        showError(await readErrorResponse(res));
        await loadState();
        return;
      }
      await loadState();
    } catch (_) {
      showError('Could not reach the server. Please try again.');
    }
  }
});

searchEl.addEventListener('input', renderBookings);
filterEl.addEventListener('change', renderBookings);

for (const el of [customerEl, startEl, endEl]) {
  el.addEventListener('input', updateQuote);
  el.addEventListener('change', () => { updateQuote(); renderCalendar(); });
}
for (const m of MACHINES) {
  const q = $('qty-' + m.id);
  q.addEventListener('input', updateQuote);
  q.addEventListener('change', updateQuote);
}

updateQuote();
renderCalendar();
renderRevenue();
loadState();
