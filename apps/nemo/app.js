'use strict';

const MACHINES = [
  { id: 'A', name: 'Orbit Rush', capacity: 2, base: 80 },
  { id: 'B', name: 'Neon Reef', capacity: 1, base: 100 },
  { id: 'C', name: 'Lucky Strike', capacity: 3, base: 60 },
  { id: 'D', name: 'Moon Rally', capacity: 1, base: 120 }
];
const MACHINE_BY_ID = Object.fromEntries(MACHINES.map((machine) => [machine.id, machine]));
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_START = '2027-07-09';
const DEFAULT_END = '2027-07-12';
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const byId = (id) => document.getElementById(id);
const elements = {
  form: byId('booking-form'),
  customer: byId('customer'),
  start: byId('start'),
  end: byId('end'),
  quote: byId('quote'),
  quoteDetail: byId('quote-detail'),
  submit: byId('submit'),
  discard: byId('discard'),
  error: byId('error'),
  notice: byId('notice'),
  modeBadge: byId('mode-badge'),
  refresh: byId('refresh'),
  revenue: byId('revenue'),
  calendar: byId('calendar'),
  calendarLoading: byId('calendar-loading'),
  calendarEmpty: byId('calendar-empty'),
  calendarRange: byId('calendar-range'),
  listLoading: byId('list-loading'),
  emptyState: byId('empty-state'),
  noResults: byId('no-results'),
  bookingList: byId('booking-list'),
  bookingCount: byId('booking-count'),
  search: byId('search'),
  filter: byId('filter')
};
const quantityInputs = Object.fromEntries(MACHINES.map((machine) => [machine.id, byId(`qty-${machine.id}`)]));

let bookings = [];
let editing = null;
let createKey = null;
let createKeySignature = '';
let sending = false;
let loadSequence = 0;

function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (year < 2026 || year > 2030 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const timestamp = Date.UTC(year, month - 1, day);
  const date = new Date(timestamp);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return timestamp;
}

function dateString(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function rangeFor(startValue, endValue) {
  const start = parseDate(startValue);
  const end = parseDate(endValue);
  if (start === null || end === null) return null;
  const days = Math.round((end - start) / DAY_MS);
  if (days < 1 || days > 14) return null;
  return { start, end, days };
}

function isWeekend(timestamp) {
  const day = new Date(timestamp).getUTCDay();
  return day === 0 || day === 6;
}

function money(amount) {
  return `$${amount}`;
}

function calculateTotal(items, range) {
  let total = 0;
  for (let timestamp = range.start; timestamp < range.end; timestamp += DAY_MS) {
    const weekend = isWeekend(timestamp);
    for (const machine of MACHINES) {
      const quantity = items[machine.id] || 0;
      if (!quantity) continue;
      total += quantity * (machine.base + (weekend ? machine.base / 4 : 0));
    }
  }
  return total;
}

function readForm() {
  const items = {};
  let quantitiesValid = true;
  for (const machine of MACHINES) {
    const raw = quantityInputs[machine.id].value;
    const quantity = raw === '' ? 0 : Number(raw);
    if (!Number.isSafeInteger(quantity) || quantity < 0) {
      quantitiesValid = false;
      continue;
    }
    if (quantity > 0) items[machine.id] = quantity;
  }
  return {
    customer: elements.customer.value.trim(),
    start: elements.start.value,
    end: elements.end.value,
    items,
    quantitiesValid
  };
}

function payloadSignature(payload) {
  return JSON.stringify({
    customer: payload.customer,
    start: payload.start,
    end: payload.end,
    items: payload.items
  });
}

function validatePayload(payload) {
  if (!payload.customer) return 'Enter a customer name before saving.';
  if (payload.customer.length > 60) return 'Customer names must be 60 characters or fewer.';
  if (parseDate(payload.start) === null || parseDate(payload.end) === null) {
    return 'Choose real start and end dates from 2026 through 2030.';
  }
  if (!rangeFor(payload.start, payload.end)) {
    return 'The rental must be 1 to 14 days. The start is included and the end is excluded.';
  }
  if (!payload.quantitiesValid) return 'Quantities must be whole numbers of zero or more.';
  if (Object.keys(payload.items).length === 0) return 'Choose at least one machine with a quantity greater than zero.';
  return '';
}

function updateQuote() {
  const payload = readForm();
  const range = rangeFor(payload.start, payload.end);
  if (!range || !payload.quantitiesValid || Object.keys(payload.items).length === 0) {
    elements.quote.textContent = money(0);
    elements.quoteDetail.textContent = Object.keys(payload.items).length === 0 && payload.quantitiesValid
      ? 'Choose machines to see the total'
      : 'Check the dates and quantities';
    return;
  }
  const total = calculateTotal(payload.items, range);
  elements.quote.textContent = money(total);
  let weekendDays = 0;
  for (let timestamp = range.start; timestamp < range.end; timestamp += DAY_MS) {
    if (isWeekend(timestamp)) weekendDays += 1;
  }
  elements.quoteDetail.textContent = `${range.days} day${range.days === 1 ? '' : 's'}${weekendDays ? ` · ${weekendDays} weekend day${weekendDays === 1 ? '' : 's'} at +25%` : ' · weekday rates'}`;
}

function setError(message) {
  elements.error.textContent = message || '';
  elements.error.hidden = !message;
}

function setNotice(message) {
  elements.notice.textContent = message || '';
  elements.notice.hidden = !message;
}

function setSending(value) {
  sending = value;
  elements.submit.disabled = value;
  elements.discard.disabled = value;
  elements.submit.setAttribute('aria-busy', String(value));
  elements.submit.textContent = value ? 'Saving…' : (editing ? 'Save changes' : 'Create booking');
}

function resetQuantities() {
  for (const machine of MACHINES) quantityInputs[machine.id].value = '0';
}

function resetAfterCreate() {
  editing = null;
  elements.customer.value = '';
  resetQuantities();
  createKey = null;
  createKeySignature = '';
  elements.modeBadge.textContent = 'Create';
  elements.discard.hidden = true;
  elements.submit.textContent = 'Create booking';
  updateQuote();
}

function resetCreateForm(withDefaultDates = true) {
  resetAfterCreate();
  if (withDefaultDates) {
    elements.start.value = DEFAULT_START;
    elements.end.value = DEFAULT_END;
  }
  updateQuote();
}

function enterEdit(booking) {
  if (sending) return;
  editing = { id: booking.id, version: booking.version };
  createKey = null;
  createKeySignature = '';
  elements.customer.value = booking.customer;
  elements.start.value = booking.start;
  elements.end.value = booking.end;
  for (const machine of MACHINES) {
    quantityInputs[machine.id].value = String(booking.items[machine.id] || 0);
  }
  elements.modeBadge.textContent = 'Editing';
  elements.discard.hidden = false;
  elements.submit.textContent = 'Save changes';
  setError('');
  setNotice('');
  updateQuote();
  renderCalendar();
  elements.form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  elements.customer.focus({ preventScroll: true });
}

function makeKey() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `tilt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

async function request(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      cache: 'no-store',
      ...options,
      headers: options.body ? { 'Content-Type': 'application/json', ...(options.headers || {}) } : (options.headers || {})
    });
  } catch (_) {
    throw new Error('Could not reach the rental desk. Check the connection and try again.');
  }
  let data;
  try {
    data = await response.json();
  } catch (_) {
    throw new Error(`The server returned an unreadable response (${response.status}).`);
  }
  if (!response.ok) {
    const error = new Error(data && typeof data.error === 'string' ? data.error : `Request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function upsertBooking(booking) {
  const index = bookings.findIndex((item) => item.id === booking.id);
  if (index === -1) bookings.push(booking);
  else bookings[index] = booking;
}

function renderRevenue() {
  const total = bookings.reduce((sum, booking) => {
    return booking.status === 'cancelled' ? sum : sum + booking.total;
  }, 0);
  elements.revenue.textContent = money(total);
}

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function actionButton(booking, action, label, className = 'button button-quiet button-small') {
  const button = makeElement('button', className, label);
  button.type = 'button';
  button.dataset.action = action;
  button.addEventListener('click', () => {
    if (action === 'edit') enterEdit(booking);
    else handleStatus(booking, action);
  });
  return button;
}

function renderBookingList() {
  const query = elements.search.value.toLowerCase();
  const status = elements.filter.value;
  const visible = bookings.filter((booking) => {
    return booking.customer.toLowerCase().includes(query) && (status === 'all' || booking.status === status);
  });

  elements.bookingCount.textContent = `${bookings.length} booking${bookings.length === 1 ? '' : 's'}`;
  elements.bookingList.replaceChildren();
  elements.emptyState.hidden = bookings.length !== 0;
  elements.noResults.hidden = !(bookings.length > 0 && visible.length === 0);
  elements.bookingList.hidden = visible.length === 0;

  for (const booking of visible) {
    const card = makeElement('article', 'booking-card');
    card.dataset.booking = booking.id;
    card.dataset.status = booking.status;

    const header = makeElement('div', 'booking-card-header');
    const identity = makeElement('div');
    identity.append(makeElement('h3', 'booking-customer', booking.customer));
    identity.append(makeElement('p', 'booking-id', booking.id));
    header.append(identity);
    header.append(makeElement('span', 'status-badge', booking.status));
    header.lastChild.dataset.status = booking.status;
    card.append(header);

    const range = rangeFor(booking.start, booking.end);
    const details = makeElement('p', 'booking-details');
    const dates = makeElement('span');
    dates.append(makeElement('strong', '', 'Dates: '));
    dates.append(document.createTextNode(`${booking.start} → ${booking.end}${range ? ` · ${range.days} day${range.days === 1 ? '' : 's'}` : ''}`));
    details.append(dates);
    const totalDetail = makeElement('span');
    totalDetail.append(makeElement('strong', '', 'Total: '));
    totalDetail.append(document.createTextNode(money(booking.total)));
    details.append(totalDetail);
    card.append(details);

    const items = makeElement('ul', 'booking-items');
    for (const machine of MACHINES) {
      const quantity = booking.items[machine.id];
      if (!quantity) continue;
      items.append(makeElement('li', '', `${machine.id} · ${machine.name} × ${quantity}`));
    }
    card.append(items);

    const footer = makeElement('div', 'booking-footer');
    footer.append(makeElement('span', 'booking-total', `Total ${money(booking.total)}`));
    const actions = makeElement('div', 'booking-actions');
    if (booking.status === 'booked') {
      actions.append(actionButton(booking, 'edit', 'Edit'));
      actions.append(actionButton(booking, 'out', 'Mark out', 'button button-primary button-small'));
      actions.append(actionButton(booking, 'cancelled', 'Cancel', 'button button-danger button-small'));
    } else if (booking.status === 'out') {
      actions.append(actionButton(booking, 'returned', 'Mark returned', 'button button-primary button-small'));
    }
    footer.append(actions);
    card.append(footer);
    elements.bookingList.append(card);
  }
}

function bookingUsesOnDay(booking, day, machineId) {
  if (booking.status !== 'booked' && booking.status !== 'out') return 0;
  if (booking.start > day || booking.end <= day) return 0;
  return booking.items[machineId] || 0;
}

function renderCalendar() {
  const startValue = elements.start.value;
  const endValue = elements.end.value;
  const range = rangeFor(startValue, endValue);
  elements.calendar.replaceChildren();
  if (!range) {
    elements.calendar.hidden = true;
    elements.calendarEmpty.hidden = false;
    elements.calendarEmpty.textContent = 'Choose a valid start and end date (1–14 days) to see the stock calendar.';
    elements.calendarRange.textContent = 'Waiting for valid dates';
    elements.calendarLoading.hidden = true;
    return;
  }

  const days = [];
  for (let index = 0; index < 7; index += 1) days.push(dateString(range.start + index * DAY_MS));
  elements.calendarRange.textContent = `${startValue} · seven-day view`;
  elements.calendarEmpty.hidden = true;
  elements.calendar.hidden = false;

  const table = makeElement('table', 'calendar-table');
  const caption = makeElement('caption', '', 'Free machines by rental day');
  caption.style.position = 'absolute';
  caption.style.width = '1px';
  caption.style.height = '1px';
  caption.style.overflow = 'hidden';
  caption.style.clip = 'rect(0 0 0 0)';
  table.append(caption);
  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  headerRow.append(makeElement('th', '', 'Machine'));
  for (let index = 0; index < days.length; index += 1) {
    const day = days[index];
    const date = new Date(range.start + index * DAY_MS);
    const th = makeElement('th');
    th.scope = 'col';
    th.append(makeElement('span', 'day-name', DAY_NAMES[date.getUTCDay()]));
    th.append(makeElement('span', 'day-number', `${MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCDate()}`));
    th.dateTime = day;
    headerRow.append(th);
  }
  thead.append(headerRow);
  table.append(thead);

  const tbody = document.createElement('tbody');
  for (const machine of MACHINES) {
    const row = document.createElement('tr');
    const heading = makeElement('th');
    heading.scope = 'row';
    heading.append(document.createTextNode(`${machine.id} · ${machine.name}`));
    heading.append(makeElement('span', '', `Capacity ${machine.capacity} · $${machine.base}/day`));
    row.append(heading);
    for (const day of days) {
      const cell = document.createElement('td');
      if (day >= startValue && day < endValue) {
        const used = bookings.reduce((sum, booking) => sum + bookingUsesOnDay(booking, day, machine.id), 0);
        const free = machine.capacity - used;
        const count = makeElement('span', `stock-count${free === 0 ? ' is-low' : ''}`, String(free));
        count.dataset.day = day;
        count.dataset.machine = machine.id;
        count.title = `${free} free ${machine.name} unit${free === 1 ? '' : 's'} on ${day}`;
        cell.append(count);
      } else {
        cell.append(makeElement('span', 'outside-range', '—'));
        cell.title = 'Outside the selected rental range';
      }
      row.append(cell);
    }
    tbody.append(row);
  }
  table.append(tbody);
  elements.calendar.append(table);
}

function renderAll() {
  renderRevenue();
  renderBookingList();
  renderCalendar();
}

async function loadDesk({ showLoading = true, quiet = false } = {}) {
  const sequence = ++loadSequence;
  if (showLoading) {
    elements.listLoading.hidden = false;
    elements.calendarLoading.hidden = false;
  }
  try {
    const data = await request('/api/state');
    if (sequence !== loadSequence) return false;
    bookings = Array.isArray(data.bookings) ? data.bookings : [];
    elements.listLoading.hidden = true;
    elements.calendarLoading.hidden = true;
    renderAll();
    return true;
  } catch (error) {
    if (sequence !== loadSequence) return false;
    elements.listLoading.hidden = true;
    elements.calendarLoading.hidden = true;
    renderAll();
    if (!quiet) setError(`Could not load the desk. ${error.message}`);
    return false;
  }
}

async function handleSubmit(event) {
  event.preventDefault();
  if (sending) return;
  setError('');
  setNotice('');
  const payload = readForm();
  const validationError = validatePayload(payload);
  if (validationError) {
    setError(validationError);
    return;
  }

  const isEdit = Boolean(editing);
  const editId = editing ? editing.id : null;
  const editVersion = editing ? editing.version : null;
  const body = {
    customer: payload.customer,
    start: payload.start,
    end: payload.end,
    items: payload.items
  };
  let url;
  let method;
  if (isEdit) {
    body.version = editVersion;
    url = `/api/bookings/${encodeURIComponent(editId)}`;
    method = 'PUT';
  } else {
    const signature = payloadSignature(payload);
    if (!createKey || createKeySignature !== signature) {
      createKey = makeKey();
      createKeySignature = signature;
    }
    body.key = createKey;
    url = '/api/bookings';
    method = 'POST';
  }

  setSending(true);
  try {
    const updated = await request(url, { method, body: JSON.stringify(body) });
    upsertBooking(updated);
    if (isEdit) resetCreateForm(true);
    else resetAfterCreate();
    renderAll();
    const message = isEdit
      ? `Changes saved for ${updated.customer}. Booking ${updated.id} is now version ${updated.version}.`
      : `Booking ${updated.id} saved for ${updated.customer}: ${updated.start} to ${updated.end}, ${money(updated.total)}.`;
    setNotice(message);
    const refreshed = await loadDesk({ showLoading: false, quiet: true });
    if (!refreshed) setNotice(`${message} Use Refresh desk to sync the latest history.`);
  } catch (error) {
    let message = error.message || 'The booking could not be saved. Please try again.';
    if (error.status === 409 && isEdit) message += ' The saved booking may have changed; review the latest desk data before retrying.';
    setError(message);
  } finally {
    setSending(false);
  }
}

async function handleStatus(booking, status) {
  if (sending) return;
  setError('');
  setNotice('');
  setSending(true);
  try {
    const updated = await request(`/api/bookings/${encodeURIComponent(booking.id)}/status`, {
      method: 'POST',
      body: JSON.stringify({ version: booking.version, status })
    });
    upsertBooking(updated);
    if (editing && editing.id === updated.id) resetCreateForm(true);
    renderAll();
    setNotice(`${updated.customer} is now ${updated.status}. Booking ${updated.id} is version ${updated.version}.`);
    const refreshed = await loadDesk({ showLoading: false, quiet: true });
    if (!refreshed) setNotice(`${updated.customer} is now ${updated.status}. Use Refresh desk to sync the latest history.`);
  } catch (error) {
    let message = error.message || 'The status could not be changed. Please try again.';
    if (error.status === 409) {
      message += ' Refresh the desk and review the latest version before trying again.';
      await loadDesk({ showLoading: false, quiet: true });
    }
    setError(message);
  } finally {
    setSending(false);
  }
}

elements.form.addEventListener('submit', handleSubmit);
elements.discard.addEventListener('click', () => {
  if (sending) return;
  resetCreateForm(true);
  setError('');
  setNotice('Edit discarded. The form is ready for a new booking.');
  renderCalendar();
});
elements.refresh.addEventListener('click', async () => {
  setError('');
  setNotice('');
  const loaded = await loadDesk();
  if (loaded) setNotice('Desk refreshed from the server.');
});
elements.search.addEventListener('input', renderBookingList);
elements.search.addEventListener('change', renderBookingList);
elements.filter.addEventListener('change', renderBookingList);
elements.customer.addEventListener('input', updateQuote);
const updateDates = () => {
  updateQuote();
  renderCalendar();
};
elements.start.addEventListener('input', updateDates);
elements.start.addEventListener('change', updateDates);
elements.end.addEventListener('input', updateDates);
elements.end.addEventListener('change', updateDates);
for (const machine of MACHINES) {
  quantityInputs[machine.id].addEventListener('input', updateQuote);
  quantityInputs[machine.id].addEventListener('change', updateQuote);
}

resetCreateForm(true);
renderAll();
loadDesk();
