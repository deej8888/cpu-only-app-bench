'use strict';

/* Tilt Rentals — front desk UI. No dependencies, single page, no reloads. */

(() => {
  const MACHINES = {
    A: { name: 'Orbit Rush', capacity: 2, rate: 80 },
    B: { name: 'Neon Reef', capacity: 1, rate: 100 },
    C: { name: 'Lucky Strike', capacity: 3, rate: 60 },
    D: { name: 'Moon Rally', capacity: 1, rate: 120 },
  };
  const IDS = ['A', 'B', 'C', 'D'];
  const DAY_MS = 86400000;
  const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const $ = (sel) => document.querySelector(sel);

  let bookings = [];
  let loaded = false;
  let editing = null;        // { id, version } while editing an existing booking
  let pendingKey = null;     // idempotency key kept for safe retry after a lost create response
  let sending = false;
  let flashId = null;        // booking row to highlight after a mutation

  /* ------------------------------------------------------------- helpers */

  function parseISO(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const [y, m, d] = s.split('-').map(Number);
    const ms = Date.UTC(y, m - 1, d);
    const dt = new Date(ms);
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    if (y < 2026 || y > 2030) return null;
    return ms;
  }

  function fmtISO(ms) {
    return new Date(ms).toISOString().slice(0, 10);
  }

  function prettyDate(day) {
    const d = new Date(day + 'T00:00:00Z');
    return `${WEEKDAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]}`;
  }

  function money(n) {
    return '$' + Number(n).toLocaleString('en-US');
  }

  function newKey() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function readJson(res) {
    try {
      return await res.json();
    } catch (_) {
      return {};
    }
  }

  function showError(msg) {
    const el = $('#error');
    el.textContent = msg;
    el.hidden = false;
    el.scrollIntoView({ block: 'nearest' });
  }

  function clearError() {
    const el = $('#error');
    el.textContent = '';
    el.hidden = true;
  }

  function calcQuote(items, startMs, endMs) {
    let total = 0;
    for (let t = startMs; t < endMs; t += DAY_MS) {
      const wknd = [0, 6].includes(new Date(t).getUTCDay());
      for (const id of IDS) {
        const qty = items[id] || 0;
        if (!qty) continue;
        let amount = MACHINES[id].rate * qty;
        if (wknd) amount += Math.round(amount * 0.25);
        total += amount;
      }
    }
    return total;
  }

  function freeOn(day, id) {
    let used = 0;
    for (const b of bookings) {
      if (b.status !== 'booked' && b.status !== 'out') continue;
      if (b.start <= day && day < b.end) used += b.items[id] || 0;
    }
    return Math.max(0, MACHINES[id].capacity - used);
  }

  /* ---------------------------------------------------------- form input */

  function collectItems() {
    const items = {};
    for (const id of IDS) {
      const v = Number($(`#qty-${id}`).value);
      if (Number.isInteger(v) && v > 0) items[id] = v;
    }
    return items;
  }

  function collectPayload() {
    const customer = $('#customer').value.trim();
    if (customer.length < 1 || customer.length > 60) {
      throw new Error('Customer name must be 1–60 characters.');
    }
    const s = parseISO($('#start').value);
    const e = parseISO($('#end').value);
    if (s === null || e === null) {
      throw new Error('Enter valid start and end dates (YYYY-MM-DD, years 2026–2030).');
    }
    const days = (e - s) / DAY_MS;
    if (days < 1 || days > 14) {
      throw new Error('Rental length must be 1 to 14 days (end date excluded).');
    }
    const items = collectItems();
    if (Object.keys(items).length === 0) {
      throw new Error('Set a quantity of at least 1 for at least one machine.');
    }
    return { customer, start: fmtISO(s), end: fmtISO(e), items };
  }

  function updateQuote() {
    const out = $('#quote');
    const s = parseISO($('#start').value);
    const e = parseISO($('#end').value);
    const items = collectItems();
    if (s === null || e === null || (e - s) / DAY_MS < 1 || Object.keys(items).length === 0) {
      out.textContent = '—';
      out.classList.add('muted');
      return;
    }
    out.classList.remove('muted');
    out.textContent = money(calcQuote(items, s, e));
  }

  /* ------------------------------------------------------------ calendar */

  function renderCalendar() {
    const host = $('#calendar');
    host.textContent = '';
    const s = parseISO($('#start').value);
    const e = parseISO($('#end').value);
    if (s === null) {
      const p = document.createElement('p');
      p.className = 'state';
      p.textContent = 'Pick a valid start date to see availability.';
      host.appendChild(p);
      return;
    }
    const horizon = s + 7 * DAY_MS;
    const limit = e !== null && e < horizon ? e : horizon;
    const days = [];
    for (let t = s; t < limit; t += DAY_MS) days.push(fmtISO(t));
    if (days.length === 0) {
      const p = document.createElement('p');
      p.className = 'state';
      p.textContent = 'The range has no rental days — the end date must be after the start date.';
      host.appendChild(p);
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'cal-grid';
    for (const day of days) {
      const card = document.createElement('div');
      card.className = 'cal-day';
      const head = document.createElement('div');
      head.className = 'cal-date';
      head.textContent = prettyDate(day);
      card.appendChild(head);
      for (const id of IDS) {
        const free = freeOn(day, id);
        const row = document.createElement('div');
        row.className = 'cal-row';
        const badge = document.createElement('span');
        badge.className = `chip chip-${id}`;
        badge.textContent = id;
        const name = document.createElement('span');
        name.className = 'cal-name';
        name.textContent = MACHINES[id].name;
        const count = document.createElement('span');
        count.className = 'cal-count' + (free === 0 ? ' zero' : '');
        count.dataset.day = day;
        count.dataset.machine = id;
        count.textContent = String(free);
        count.title = `${free} of ${MACHINES[id].capacity} free on ${day}`;
        row.append(badge, name, count);
        card.appendChild(row);
      }
      grid.appendChild(card);
    }
    host.appendChild(grid);
  }

  /* -------------------------------------------------------------- revenue */

  function renderRevenue() {
    const total = bookings
      .filter((b) => b.status !== 'cancelled')
      .reduce((sum, b) => sum + b.total, 0);
    $('#revenue').textContent = money(total);
  }

  /* ------------------------------------------------------------ bookings */

  function statusClass(status) {
    return 'status status-' + status;
  }

  function machineSummary(items) {
    return Object.entries(items)
      .map(([id, qty]) => `${qty}× ${MACHINES[id].name} (${id})`)
      .join(' · ');
  }

  function renderList() {
    const host = $('#list');
    host.textContent = '';

    if (!loaded) {
      const p = document.createElement('p');
      p.className = 'state';
      p.textContent = 'Loading bookings…';
      host.appendChild(p);
      return;
    }

    const q = $('#search').value.trim().toLowerCase();
    const f = $('#filter').value;
    const rows = bookings
      .filter((b) => (f === 'all' || b.status === f) && b.customer.toLowerCase().includes(q))
      .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.id < b.id ? -1 : 1));

    if (bookings.length === 0) {
      const p = document.createElement('p');
      p.className = 'state';
      p.textContent = 'No bookings yet — create the first one with the form above.';
      host.appendChild(p);
      return;
    }
    if (rows.length === 0) {
      const p = document.createElement('p');
      p.className = 'state';
      p.textContent = 'No bookings match the current search and status filter.';
      host.appendChild(p);
      return;
    }

    for (const b of rows) {
      const card = document.createElement('article');
      card.className = 'booking' + (b.id === flashId ? ' flash' : '');
      card.dataset.booking = b.id;

      const top = document.createElement('div');
      top.className = 'booking-top';
      const cust = document.createElement('strong');
      cust.className = 'booking-customer';
      cust.textContent = b.customer; // rendered literally via textContent
      const badge = document.createElement('span');
      badge.className = statusClass(b.status);
      badge.textContent = b.status;
      top.append(cust, badge);
      card.appendChild(top);

      const dates = document.createElement('p');
      dates.className = 'booking-dates';
      const days = (parseISO(b.end) - parseISO(b.start)) / DAY_MS;
      dates.textContent = `${b.start} → ${b.end} · ${days} day${days === 1 ? '' : 's'}`;
      card.appendChild(dates);

      const machines = document.createElement('p');
      machines.className = 'booking-machines';
      machines.textContent = machineSummary(b.items);
      card.appendChild(machines);

      const meta = document.createElement('div');
      meta.className = 'booking-meta';
      const total = document.createElement('span');
      total.className = 'booking-total';
      total.textContent = money(b.total);
      const ver = document.createElement('span');
      ver.className = 'booking-version';
      ver.textContent = 'v' + b.version;
      meta.append(total, ver);
      card.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'booking-actions';
      const mkBtn = (action, label, cls) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-small' + (cls ? ' ' + cls : '');
        btn.dataset.action = action;
        btn.textContent = label;
        return btn;
      };
      if (b.status === 'booked') {
        actions.append(
          mkBtn('edit', 'Edit', 'btn-ghost'),
          mkBtn('out', 'Mark out', 'btn-cyan'),
          mkBtn('cancelled', 'Cancel', 'btn-danger')
        );
      } else if (b.status === 'out') {
        actions.append(mkBtn('returned', 'Mark returned', 'btn-green'));
      }
      card.appendChild(actions);

      host.appendChild(card);
    }

    if (flashId) {
      const el = host.querySelector(`[data-booking="${CSS.escape(flashId)}"]`);
      if (el) el.scrollIntoView({ block: 'nearest' });
      flashId = null;
    }
  }

  function renderAll() {
    renderRevenue();
    renderCalendar();
    renderList();
  }

  /* --------------------------------------------------------------- edits */

  function resetCustomerAndQuantities() {
    $('#customer').value = '';
    for (const id of IDS) $(`#qty-${id}`).value = '0';
  }

  function exitEditMode() {
    editing = null;
    $('#form-title').textContent = 'New booking';
    $('#edit-note').hidden = true;
    $('#submit').textContent = 'Create booking';
    $('#discard').hidden = true;
  }

  function startEdit(b) {
    editing = { id: b.id, version: b.version };
    $('#customer').value = b.customer;
    $('#start').value = b.start;
    $('#end').value = b.end;
    for (const id of IDS) $(`#qty-${id}`).value = String(b.items[id] || 0);
    $('#form-title').textContent = 'Edit booking';
    $('#edit-id').textContent = b.id;
    $('#edit-note').hidden = false;
    $('#submit').textContent = 'Save changes';
    $('#discard').hidden = false;
    clearError();
    updateQuote();
    renderCalendar();
    $('#form-panel').scrollIntoView({ block: 'start' });
    $('#customer').focus();
  }

  /* ----------------------------------------------------------- mutations */

  async function loadState() {
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      if (!res.ok) throw new Error('server responded with ' + res.status);
      const data = await res.json();
      bookings = Array.isArray(data.bookings) ? data.bookings : [];
      loaded = true;
    } catch (err) {
      loaded = false;
      showError('Could not load data from the server. Check that it is running, then press Refresh. (' + err.message + ')');
    }
    renderAll();
  }

  async function changeStatus(b, status) {
    clearError();
    try {
      const res = await fetch(`/api/bookings/${encodeURIComponent(b.id)}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: b.version, status }),
      });
      const data = await readJson(res);
      if (!res.ok) throw new Error(data.error || 'request failed with ' + res.status);
      flashId = b.id;
      await loadState();
    } catch (err) {
      showError('Could not update booking: ' + err.message);
    }
  }

  async function submitForm(ev) {
    ev.preventDefault();
    if (sending) return;
    clearError();

    let payload;
    try {
      payload = collectPayload();
    } catch (err) {
      showError(err.message);
      return;
    }

    sending = true;
    $('#submit').disabled = true;
    let networkLost = false;

    try {
      if (editing) {
        const id = editing.id;
        let res;
        try {
          res = await fetch('/api/bookings/' + encodeURIComponent(id), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...payload, version: editing.version }),
          });
        } catch (_) {
          networkLost = true;
          throw new Error('Network error — the change may or may not have been saved. Check the list, then try again.');
        }
        const data = await readJson(res);
        if (!res.ok) throw new Error(data.error || 'request failed with ' + res.status);
        flashId = id;
        exitEditMode();
        resetCustomerAndQuantities();
        await loadState();
      } else {
        if (!pendingKey) pendingKey = newKey(); // reused on retry after a lost response
        let res;
        try {
          res = await fetch('/api/bookings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...payload, key: pendingKey }),
          });
        } catch (_) {
          networkLost = true;
          throw new Error('Network error — the booking may or may not have been saved. Press the button again to retry safely with the same key.');
        }
        const data = await readJson(res);
        pendingKey = null; // we got an answer; next booking gets a fresh key
        if (!res.ok) throw new Error(data.error || 'request failed with ' + res.status);
        flashId = data.id;
        resetCustomerAndQuantities();
        await loadState();
      }
    } catch (err) {
      showError(err.message);
      if (!networkLost) pendingKey = null; // server answered; a rejected request consumed nothing
    } finally {
      sending = false;
      $('#submit').disabled = false;
    }
  }

  /* --------------------------------------------------------------- wiring */

  $('#booking-form').addEventListener('submit', submitForm);

  $('#discard').addEventListener('click', () => {
    exitEditMode();
    resetCustomerAndQuantities();
    clearError();
    updateQuote();
    renderCalendar();
  });

  $('#refresh').addEventListener('click', () => {
    clearError();
    loadState();
  });

  $('#search').addEventListener('input', renderList);
  $('#filter').addEventListener('change', renderList);

  for (const sel of ['#start', '#end', '#qty-A', '#qty-B', '#qty-C', '#qty-D']) {
    $(sel).addEventListener('input', () => {
      updateQuote();
      renderCalendar();
    });
  }

  $('#list').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-action]');
    if (!btn) return;
    const card = btn.closest('[data-booking]');
    if (!card) return;
    const id = card.dataset.booking;
    const b = bookings.find((x) => x.id === id);
    if (!b) return;
    const action = btn.dataset.action;
    if (action === 'edit') {
      startEdit(b);
    } else if (action === 'out' || action === 'returned' || action === 'cancelled') {
      changeStatus(b, action);
    }
  });

  /* ---------------------------------------------------------------- start */

  updateQuote();
  loadState();
})();