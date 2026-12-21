/* Tilt Rentals selftest — runs as an async function in Chromium with the app
 * loaded on a fresh DB. Uses same-origin fetch; throws on any failure. */
(async function selftest() {
  const assert = (cond, msg) => {
    if (!cond) throw new Error('selftest failed: ' + msg);
  };

  const j = async (res) => {
    const text = await res.text();
    try { return { status: res.status, body: JSON.parse(text) }; }
    catch (_) { return { status: res.status, body: null }; }
  };

  const post = (url, payload) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

  const JSON_HEADERS = { 'Content-Type': 'application/json' };

  const put = (url, payload) =>
    fetch(url, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  /* The page must be up with the core controls present. */
  for (const sel of ['#customer', '#start', '#end', '#qty-A', '#quote', '#submit',
                     '#error', '#refresh', '#revenue', '#search', '#filter']) {
    assert(document.querySelector(sel), 'page is missing ' + sel);
  }

  /* Fresh DB: state should start empty (or at least load). */
  let r = await j(await fetch('/api/state', { cache: 'no-store' }));
  assert(r.status === 200 && Array.isArray(r.body.bookings), 'GET /api/state works');

  /* Availability shape. */
  r = await j(await fetch('/api/availability?start=2027-07-09&end=2027-07-12'));
  assert(r.status === 200, 'availability returns 200');
  assert(r.body.available && r.body.available.A === 2 && r.body.available.B === 1 &&
         r.body.available.C === 3 && r.body.available.D === 1, 'fresh availability matches capacities');

  /* Create a booking with a key: 201, version 1, status booked, weekend surcharge.
   * 2027-07-09 (Fri) + 2027-07-10 (Sat) + 2027-07-11 (Sun) = 80 + 100 + 100 = 280 for A x1. */
  const payload = { customer: 'Self Test <b>', start: '2027-07-09', end: '2027-07-12', items: { A: 1 } };
  const key = 'selftest-key-1';
  r = await j(await post('/api/bookings', { ...payload, key }));
  assert(r.status === 201, 'create returns 201 (got ' + r.status + ')');
  const created = r.body;
  assert(created.id && created.version === 1 && created.status === 'booked', 'new booking shape');
  assert(created.total === 280, 'weekend surcharge total is 280 (got ' + created.total + ')');

  /* Exact replay with same key returns 200 and the same booking. */
  r = await j(await post('/api/bookings', { ...payload, key }));
  assert(r.status === 200 && r.body.id === created.id && r.body.version === 1, 'idempotent replay returns 200 same booking');

  /* Replay with item order shuffled still counts as the same request. */
  r = await j(await post('/api/bookings', { customer: 'Self Test <b>', end: '2027-07-12', start: '2027-07-09',
    items: { A: 1 }, key }));
  assert(r.status === 200 && r.body.id === created.id, 'replay ignores item/key order');

  /* Same key, different payload -> 409. */
  r = await j(await post('/api/bookings', { ...payload, items: { A: 2 }, key }));
  assert(r.status === 409, 'same key different payload is 409');

  /* Capacity: A has cap 2, one used; two more A on overlapping days -> 409. */
  r = await j(await post('/api/bookings', { customer: 'Overbook', start: '2027-07-09', end: '2027-07-10',
    items: { A: 2 }, key: 'selftest-key-over' }));
  assert(r.status === 409, 'over capacity is 409');

  /* A rejected request must not consume its key. */
  r = await j(await post('/api/bookings', { customer: 'Overbook', start: '2027-07-09', end: '2027-07-10',
    items: { A: 1 }, key: 'selftest-key-over' }));
  assert(r.status === 201, 'key of a rejected request is reusable');
  const filler = r.body;

  /* Bad payloads are 400. */
  r = await fetch('/api/bookings', { method: 'POST', headers: JSON_HEADERS, body: '{oops' });
  assert(r.status === 400, 'malformed JSON is 400');
  r = await j(await post('/api/bookings', { customer: '', start: '2027-07-09', end: '2027-07-10', items: { A: 1 }, key: 'k2' }));
  assert(r.status === 400, 'empty customer is 400');
  r = await j(await post('/api/bookings', { customer: 'X', start: '2027-07-09', end: '2027-07-10', items: { Z: 1 }, key: 'k3' }));
  assert(r.status === 400, 'unknown machine is 400');
  r = await j(await post('/api/bookings', { customer: 'X', start: '2027-07-09', end: '2027-07-09', items: { A: 1 }, key: 'k4' }));
  assert(r.status === 400, 'zero-day range is 400');
  r = await j(await post('/api/bookings', { customer: 'X', start: '2025-07-09', end: '2025-07-10', items: { A: 1 }, key: 'k5' }));
  assert(r.status === 400, 'out-of-range year is 400');

  /* Client-supplied total/version are ignored on create. */
  r = await j(await post('/api/bookings', { customer: 'Spoofed', start: '2027-07-13', end: '2027-07-14',
    items: { C: 1 }, total: 99999, version: 42, status: 'returned', key: 'selftest-key-spoof' }));
  assert(r.status === 201 && r.body.total === 60 && r.body.version === 1 && r.body.status === 'booked',
    'server ignores client total/version/status');
  const spoof = r.body;

  /* Status flow: booked -> out (version 2), out -> returned (version 3). */
  r = await j(await post(`/api/bookings/${created.id}/status`, { version: 1, status: 'out' }));
  assert(r.status === 200 && r.body.status === 'out' && r.body.version === 2, 'booked -> out works');
  r = await j(await post(`/api/bookings/${created.id}/status`, { version: 2, status: 'returned' }));
  assert(r.status === 200 && r.body.status === 'returned' && r.body.version === 3, 'out -> returned works');
  r = await j(await post(`/api/bookings/${created.id}/status`, { version: 3, status: 'out' }));
  assert(r.status === 409, 'returned -> out is illegal (409)');
  r = await j(await post(`/api/bookings/${spoof.id}/status`, { version: 99, status: 'out' }));
  assert(r.status === 409, 'stale version is 409');

  /* Editing: PUT bumps version; only booked can be edited. */
  r = await j(await put(`/api/bookings/${filler.id}`, { customer: 'Filler Renamed', start: '2027-07-09',
    end: '2027-07-10', items: { A: 1 }, version: 1 }));
  assert(r.status === 200 && r.body.customer === 'Filler Renamed' && r.body.version === 2, 'edit works');
  r = await j(await put(`/api/bookings/${spoof.id}`, { customer: 'Spoofed', start: '2027-07-13',
    end: '2027-07-14', items: { C: 1 }, version: 1 }));
  assert(r.status === 409, 'editing a returned booking is 409');

  /* Cancel releases stock: cancel filler, availability for those days is full again. */
  r = await j(await post(`/api/bookings/${filler.id}/status`, { version: 2, status: 'cancelled' }));
  assert(r.status === 200 && r.body.status === 'cancelled', 'booked -> cancelled works');
  r = await j(await fetch('/api/availability?start=2027-07-09&end=2027-07-10'));
  assert(r.body.available.A === 2, 'cancelled booking releases stock');

  /* Missing resource -> 404. */
  r = await j(await put('/api/bookings/nope_nope', { customer: 'X', start: '2027-07-09', end: '2027-07-10',
    items: { A: 1 }, version: 1 }));
  assert(r.status === 404, 'missing booking is 404');

  /* UI smoke: create through the real form, then check the list row appears. */
  document.querySelector('#customer').value = 'UI Tester';
  document.querySelector('#start').value = '2027-08-02';
  document.querySelector('#end').value = '2027-08-04';
  document.querySelector('#qty-B').value = '1';
  document.querySelector('#qty-B').dispatchEvent(new Event('input', { bubbles: true }));
  await wait(50);
  const quote = document.querySelector('#quote').textContent;
  assert(quote !== '—' && quote !== '$0' && quote.indexOf('$') === 0, 'live quote renders (' + quote + ')');
  document.querySelector('#submit').click();
  await wait(400);
  const row = document.querySelector('[data-booking] .booking-customer');
  const customers = Array.from(document.querySelectorAll('.booking-customer')).map((el) => el.textContent);
  assert(customers.includes('UI Tester'), 'form-created booking shows in the list');

  /* Search + filter intersect. */
  const search = document.querySelector('#search');
  search.value = 'ui';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(30);
  assert(document.querySelectorAll('#list .booking').length === 1, 'search filters by case-insensitive substring');
  const filter = document.querySelector('#filter');
  filter.value = 'cancelled';
  filter.dispatchEvent(new Event('change', { bubbles: true }));
  await wait(30);
  assert(document.querySelectorAll('#list .booking').length === 0, 'filters intersect (search + status)');
  search.value = '';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  filter.value = 'all';
  filter.dispatchEvent(new Event('change', { bubbles: true }));

  /* Calendar counts render with the required data attributes. */
  const count = document.querySelector('[data-day="2027-08-02"][data-machine="B"]');
  assert(count, 'calendar shows per-day machine counts with data-day/data-machine');
  assert(count.textContent.trim() === '0', 'B shows 0 free after the UI booking');

  /* Revenue counts all non-cancelled bookings including returned. */
  r = await j(await fetch('/api/state', { cache: 'no-store' }));
  const expectedRevenue = r.body.bookings
    .filter((b) => b.status !== 'cancelled')
    .reduce((s, b) => s + b.total, 0);
  const shown = document.querySelector('#revenue').textContent.replace(/[$,]/g, '');
  assert(Number(shown) === expectedRevenue, 'revenue matches server state');

  console.log('selftest: all checks passed');
})().catch((err) => { throw err; });