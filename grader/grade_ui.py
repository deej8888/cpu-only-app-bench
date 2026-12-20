import re
import sys
from datetime import date, timedelta
from pathlib import Path

from grade_api import booking, default, inventory, payload, same
from host import browser, save, serve
from playwright.sync_api import expect


def run(src, dest):
    results = []

    def case(name, width=1280, cat="workflows", seed=None):
        def mark(fn):
            out = {"name": name, "category": cat, "ok": False, "detail": ""}
            try:
                with serve(src) as a:
                    seeded = seed(a) if seed else None
                    with browser(a, width, 800 if width == 360 else 900) as (p, issues):
                        context = Desk(p, a, seeded, issues)
                        try:
                            detail = fn(context)
                        except Exception:
                            try:
                                p.screenshot(
                                    path=dest / f"failure-{len(results) + 1}.png",
                                    timeout=1700,
                                )
                            except Exception:
                                pass
                            raise
                        out.update(ok=True, detail=detail or "")
            except Exception as ex:
                out["detail"] = (str(ex) or type(ex).__name__)[:380]
            results.append(out)
            save(dest / "ui.json", results)
            if not out["ok"]:
                print(cat, name, out["detail"][:170])
            return fn

        return mark

    @case("Loads four machines, initial dates and live inventory")
    def initial(x):
        same(x.value("#start"), default)
        same(x.value("#end"), "2027-07-12")
        x.money("#revenue", 0)
        for m, capacity in inventory.items():
            same(x.value("#qty-" + m), "0")
            for i in range(3):
                x.stock(m, f"2027-07-{9 + i:02}", capacity)
        x.fill("#end", "2027-07-16")
        x.pause()
        for m, capacity in inventory.items():
            for i in range(7):
                x.stock(m, f"2027-07-{9 + i:02}", capacity)
        text = x.p.locator("body").inner_text().lower()
        for n, price in [
            ("orbit rush", 80),
            ("neon reef", 100),
            ("lucky strike", 60),
            ("moon rally", 120),
        ]:
            assert n in text and str(price) in text, (
                "Machine name or rate missing for " + n
            )
        assert not x.issues, str(x.issues[:1])

    @case("Live cart reprices as dates and quantities change")
    def quotes(x):
        x.fill("#qty-B", "1")
        x.fill("#qty-C", "2")
        x.money("#quote", 770)
        x.fill("#end", "2027-07-11")
        x.money("#quote", 495)
        x.fill("#start", "2027-07-10")
        x.money("#quote", 275)
        x.fill("#qty-C", "0")
        x.money("#quote", 125)

    @case("Books a mixed cart on a phone and clears the form", 360)
    def create(x):
        x.order("Reese Club", {"C": 2, "D": 1})
        x.click("#submit")
        x.pause()
        b = x.only()
        booking(b, payload(items={"C": 2, "D": 1}, customer="Reese Club"), 840)
        x.row(b).wait_for()
        same(x.value("#customer"), "")
        for m in inventory:
            same(x.value("#qty-" + m), "0")
        x.money("#revenue", 840)
        x.stock("C", default, 1)
        x.stock("D", default, 0)

    @case("Reload preserves real bookings and renders names as text")
    def reload(x):
        who = "Harper <b>Club</b> & Co"
        x.order(who, {"A": 1})
        x.click("#submit")
        x.pause()
        b = x.only()
        x.p.reload()
        x.pause()
        row = x.row(b)
        row.wait_for()
        t = row.inner_text()
        assert who in t, "Customer text altered or interpreted as HTML"
        assert "280" in t and "booked" in t.lower(), "Row lacks amount or status"
        assert "orbit rush" in t.lower() or re.search(r"\bA\b", t), (
            "Row lacks machine details"
        )
        x.money("#revenue", 280)

    @case("Edit preloads the full cart and discard leaves it alone", seed=one)
    def discard(x):
        x.action(x.data, "edit")
        same(x.value("#customer"), "Morgan Lee")
        same(x.value("#qty-A"), "1")
        x.fill("#customer", "Will not save")
        x.click("#discard")
        x.pause()
        same(x.value("#customer"), "")
        same(x.only()["version"], 1)
        same(x.only()["customer"], "Morgan Lee")

    @case("Changes customer, date range and machines on an existing booking", seed=one)
    def edit(x):
        x.action(x.data, "edit")
        x.fill("#customer", "Nell")
        x.fill("#end", "2027-07-14")
        x.fill("#start", "2027-07-12")
        x.fill("#qty-A", "0")
        x.fill("#qty-B", "1")
        x.money("#quote", 200)
        x.click("#submit")
        x.pause()
        b = x.only()
        same(b["version"], 2)
        same(b["id"], x.data["id"])
        same(b["items"], {"B": 1})
        same(b["customer"], "Nell")
        x.money("#revenue", 200)
        x.fill("#end", "2027-07-16")
        x.fill("#start", default)
        x.pause()
        x.stock("B", "2027-07-12", 0)
        assert "Nell" in x.row(b).inner_text(), "Edit did not reach list"

    @case("Cancels from a phone and restores availability", 360, seed=one)
    def cancel(x):
        x.action(x.data, "cancelled")
        same(x.only()["status"], "cancelled")
        x.money("#revenue", 0)
        x.stock("A", default, 2)
        assert "cancelled" in x.row(x.data).inner_text().lower(), "Status not refreshed"
        same(x.row(x.data).locator("button[data-action]:visible").count(), 0)

    @case("Marks out and returned without losing revenue", seed=one)
    def out(x):
        x.action(x.data, "out")
        same(x.only()["status"], "out")
        x.stock("A", default, 1)
        x.action(x.data, "returned")
        same(x.only()["status"], "returned")
        x.stock("A", default, 2)
        x.money("#revenue", 280)
        assert "returned" in x.row(x.data).inner_text().lower(), "Missing return status"

    @case("Customer and status filters intersect without altering revenue", seed=mixed)
    def filters(x):
        x.money("#revenue", 930)
        x.fill("#search", "CLub")
        x.pause()
        x.ids(x.data[:2])
        x.l("#filter").select_option("out")
        x.pause()
        x.ids([x.data[1]])
        x.money("#revenue", 930)
        x.l("#filter").select_option("cancelled")
        x.pause()
        x.ids([])
        x.fill("#search", "")
        x.pause()
        x.ids([x.data[3]])

    @case("Calendar moves across month end and reflects daily stock", seed=calendar)
    def shift(x):
        x.fill("#end", "2027-08-05")
        x.fill("#start", "2027-07-29")
        x.pause()
        for i, want in enumerate([2, 1, 0, 0, 1, 2, 2]):
            x.stock("A", (date(2027, 7, 29) + timedelta(days=i)).isoformat(), want)

    @case("Refresh picks up another desk’s booking and cancellation")
    def refresh(x):
        b = x.a.add(payload())
        x.click("#refresh")
        x.pause()
        x.row(b).wait_for()
        x.stock("A", default, 1)
        x.money("#revenue", 280)
        x.a.move(b, "cancelled")
        x.click("#refresh")
        x.pause()
        x.money("#revenue", 0)
        x.stock("A", default, 2)
        assert "cancelled" in x.row(b).inner_text().lower(), (
            "Another desk’s change missing"
        )

    @case("Handles stock conflict, keeps the draft and allows correction")
    def conflict(x):
        x.order("Skye", {"A": 2})
        x.a.add(payload("other"))
        x.click("#submit")
        x.pause()
        x.error()
        same(x.value("#customer"), "Skye")
        same(x.value("#qty-A"), "2")
        x.fill("#qty-A", "1")
        x.click("#submit")
        x.pause()
        same(len(x.a.state()), 2)
        x.stock("A", default, 0)

    @case("Conflicting edits retain the newer server version", seed=one)
    def stale(x):
        x.action(x.data, "edit")
        x.fill("#customer", "Old desk")
        x.a.edit(x.data, dict(customer="Newest"))
        x.click("#submit")
        x.pause()
        x.error()
        same(x.value("#customer"), "Old desk")
        same(x.only()["customer"], "Newest")

    @case("A delayed request prevents double submission")
    def disabled(x):
        x.order("Wait", {"A": 1})
        held = []
        x.p.route("**/api/bookings", lambda r: held.append(r))
        x.click("#submit")
        x.pause()
        try:
            same(len(held), 1)
            assert x.l("#submit").is_disabled(), "Submit still enabled during request"
        finally:
            for r in held:
                r.continue_()
        x.pause()
        same(len(x.a.state()), 1)

    @case("Retries a lost success response without a second booking")
    def lost(x):
        x.order("Taylor", {"A": 1})
        requests_seen = []

        def lose_first(route):
            requests_seen.append(route.request.post_data_json)
            if len(requests_seen) == 1:
                r = route.fetch(timeout=4500)
                if r.status != 201:
                    x.issues.append("Expected booking before connection loss")
                route.abort("failed")
            else:
                route.continue_()

        x.p.route("**/api/bookings", lose_first)
        x.click("#submit")
        x.pause()
        same(len(x.a.state()), 1)
        if len(requests_seen) == 1:
            x.error()
            same(x.value("#customer"), "Taylor")
            x.click("#submit")
            x.pause()
        assert len(requests_seen) >= 2, "No retry observed"
        same(requests_seen[0]["key"], requests_seen[1]["key"])
        same(len(x.a.state()), 1)
        x.money("#revenue", 280)
        x.row(x.only()).wait_for()
        return "Server committed the first save. A retry kept one booking."

    @case("Two intentional identical bookings get different keys")
    def distinct(x):
        for i in range(2):
            x.order("Repeat order", {"A": 1})
            x.click("#submit")
            x.pause()
        state = x.a.state()
        same(len(state), 2)
        same(len({b["id"] for b in state}), 2)
        x.money("#revenue", 560)
        x.stock("A", default, 0)

    @case("360 px phone stays inside the viewport", 360, "access", populated)
    def phone(x):
        x.screenshot(dest / "phone.png")
        return x.fit()

    @case("1280 px layout stays inside the viewport", 1280, "access", populated)
    def desktop(x):
        x.screenshot(dest / "desktop.png")
        return x.fit()

    @case("Phone form fields and submit are at least 44 × 44", 360, "access", populated)
    def form_sizes(x):
        return x.sizes("#customer,#start,#end,#qty-A,#qty-B,#qty-C,#qty-D,#submit", 8)

    @case(
        "Phone list and action controls are at least 44 × 44", 360, "access", populated
    )
    def controls(x):
        return x.sizes("#search,#filter,#refresh,[data-booking] button[data-action]", 7)

    @case("Named form fields, filters and action buttons", 1280, "access", populated)
    def labels(x):
        controls = x.l("input:visible,select:visible,button:visible")
        assert controls.count() >= 14, "Missing expected controls"
        for i in range(controls.count()):
            c = controls.nth(i)
            try:
                expect(c).to_have_accessible_name(re.compile(r"\S"), timeout=450)
            except Exception:
                raise ValueError(
                    "Control lacks an accessible name · "
                    + c.evaluate("el=>el.id||el.outerHTML.slice(0,85)")
                )

    @case("Tab reaches core controls with visible focus", 1280, "access", one)
    def keyboard(x):
        needed = {
            "customer",
            "start",
            "end",
            "qty-A",
            "qty-B",
            "qty-C",
            "qty-D",
            "submit",
            "search",
            "filter",
            "refresh",
        }
        focused = set()
        visible = set()
        x.order("Keyboard", {"C": 1})
        x.p.evaluate("document.activeElement.blur()")
        js = """el=>{const c=getComputedStyle(el);return [c.outlineStyle,c.outlineWidth,c.outlineColor,c.boxShadow,c.borderColor,c.backgroundColor]}"""
        x.p.mouse.move(0, 0)
        baseline = {i: x.l("#" + i).evaluate(js) for i in needed}
        for _ in range(70):
            x.p.keyboard.press("Tab")
            ident = x.p.evaluate("document.activeElement.id")
            if ident in needed and ident not in focused:
                focused.add(ident)
                x.p.wait_for_timeout(130)
                style = x.l("#" + ident).evaluate(js)
                if style != baseline[ident] or x.l("#" + ident).evaluate(
                    """el=>{for(let z=el.parentElement;z;z=z.parentElement){if([...document.styleSheets].some(s=>[...s.cssRules].some(r=>r.selectorText?.includes(':focus-within')&&z.matches(r.selectorText))))return true}return false}"""
                ):
                    visible.add(ident)
            if focused == needed:
                break
        assert focused == needed, "Unreachable by Tab · " + ", ".join(
            sorted(needed - focused)
        )
        assert visible == needed, "No visible focus change · " + ", ".join(
            sorted(needed - visible)
        )

    assert len(results) == 22
    return results


def one(a):
    return a.add(payload())


def mixed(a):
    b = a.add(payload("alpha", customer="Oak Club"))
    c = a.move(a.add(payload("beta", {"B": 1}, customer="West Club")), "out")
    d = a.add(
        payload("gamma", {"C": 2}, "2027-07-10", "2027-07-12", customer="Summer Hall")
    )
    e = a.move(a.add(payload("delta", {"D": 1}, customer="Civic Arts")), "cancelled")
    return [b, c, d, e]


def populated(a):
    # Keep layout checks usable even if a status endpoint is broken.
    try:
        return mixed(a)
    except (AssertionError, KeyError):
        for i in range(4):
            a.call(
                "POST",
                "/api/bookings",
                payload(
                    "backup" + str(i),
                    {"C": 1},
                    f"2027-08-0{i + 1}",
                    f"2027-08-0{i + 2}",
                    "West Team " + str(i),
                ),
            )
        return a.state()


def calendar(a):
    a.add(payload("first", {"A": 1}, "2027-07-30", "2027-08-02"))
    a.add(payload("second", {"A": 1}, "2027-07-31", "2027-08-03"))


class Desk:
    def __init__(self, page, api, data, issues):
        self.a, self.p, self.data, self.issues = api, page, data, issues
        self.l = page.locator

    def row(self, b):
        return self.l(f'[data-booking="{b["id"]}"]')

    def click(self, sel):
        self.l(sel).click()

    def pause(self):
        self.p.wait_for_timeout(425)

    def only(self):
        state = self.a.state()
        same(len(state), 1)
        return state[0]

    def value(self, sel):
        return self.l(sel).input_value()

    def fill(self, sel, value):
        self.l(sel).fill(value)
        self.l(sel).blur()

    def order(self, who, items):
        self.fill("#customer", who)
        for m, n in items.items():
            self.fill("#qty-" + m, str(n))
        self.p.wait_for_timeout(170)

    def action(self, b, action):
        self.row(b).locator(f'[data-action="{action}"]').click()
        self.pause()

    def money(self, sel, n):
        self.p.wait_for_timeout(290)
        loc = self.l(sel)
        loc.wait_for()
        text = loc.inner_text().replace(",", "")
        assert re.search(r"(?<![0-9.])" + str(n) + r"(?:\.00)?(?![0-9.])", text), (
            f"Expected {n} in {sel}, saw {text[:75]}"
        )

    def ids(self, rows):
        same(
            sorted(
                self.l("[data-booking]:visible").evaluate_all(
                    "es=>es.map(e=>e.dataset.booking)"
                )
            ),
            sorted(str(b["id"]) for b in rows),
        )

    def stock(self, m, d, n):
        cell = self.l(f'[data-machine="{m}"][data-day="{d}"]:visible').first
        same(cell.inner_text().strip(), str(n))

    def error(self):
        loc = self.l("#error")
        loc.wait_for()
        assert loc.inner_text().strip(), "Empty error message"

    def sizes(self, sel, count):
        sizes = self.l(sel).evaluate_all(
            """es=>es.map(el=>{let b=el.getBoundingClientRect();return [el.id||el.dataset.action,b.width,b.height]}).filter(e=>e[1]&&e[2])"""
        )
        assert len(sizes) >= count, "Missing or hidden controls"
        small = [f"{i} {w:.1f} × {h:.1f}" for i, w, h in sizes if w < 44 or h < 44]
        assert not small, ", ".join(small[:5])
        return str(len(sizes)) + " controls measured"

    def screenshot(self, file):
        self.p.screenshot(
            path=file, animations="disabled", full_page=True, timeout=3500
        )
        self.p.screenshot(
            path=file.with_name("above-" + file.name),
            animations="disabled",
            timeout=3500,
        )

    def fit(self):
        w = self.p.evaluate("[innerWidth,document.documentElement.scrollWidth]")
        assert w[1] <= w[0] + 1, f"Page {w[1]} px wide in {w[0]} px viewport"
        assert self.l("[data-booking]:visible").count() >= 4, "Missing booking list"
        return f"{w[1]} px content in {w[0]} px viewport"


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        p = Path(arg).resolve()
        print(p.parent.name, sum(v["ok"] for v in run(p, p.parent)), "of 22")
