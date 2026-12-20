"""HTTP, disk and multi-process checks on an unmodified app."""

import re
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests
from host import save, serve

inventory = {"A": 2, "B": 1, "C": 3, "D": 1}
default = "2027-07-09"


def payload(
    key="r1", items=None, start=default, end="2027-07-12", customer="Morgan Lee"
):
    return dict(
        key=key,
        items=items if items is not None else {"A": 1},
        start=start,
        end=end,
        customer=customer,
    )


def same(got, want):
    assert got == want, "Expected " + str(want)[:145] + ", got " + str(got)[:170]


def booking(b, req, total, ver=1, status="booked"):
    assert (
        isinstance(b, dict)
        and isinstance(b.get("id"), (str, int))
        and str(b["id"])
        and re.fullmatch(r"[a-zA-Z0-9_.~-]+", str(b["id"]))
    ), "Missing or invalid booking id"
    for k, v in dict(
        customer=req["customer"].strip(),
        items=req["items"],
        start=req["start"],
        end=req["end"],
        total=total,
        version=ver,
        status=status,
    ).items():
        try:
            same(b.get(k), v)
        except AssertionError as e:
            raise AssertionError(k + " · " + str(e))


def err(v):
    assert (
        isinstance(v, dict) and isinstance(v.get("error"), str) and v["error"].strip()
    ), "Expected an error message in JSON"


def parallel(jobs):
    barrier = threading.Barrier(len(jobs), timeout=10)

    def run(fn):
        barrier.wait()
        return fn()

    with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
        return list(pool.map(run, jobs))


def run(src, dest):
    results = []

    def case(name):
        def mark(fn):
            out = dict(name=name, ok=False, detail="")
            try:
                with tempfile.TemporaryDirectory() as t:
                    with serve(src, Path(t)) as a:
                        info = fn(a, Path(t))
                out.update(ok=True, detail=info or "")
            except Exception as e:
                out["detail"] = (str(e) or type(e).__name__)[:350]
            results.append(out)
            save(dest / "api.json", results)
            if not out["ok"]:
                print("API", name, out["detail"][:150])
            return fn

        return mark

    @case("Starts empty and reports all four capacities")
    def baseline(a, t):
        same(a.state(), [])
        same(a.avail(), inventory)
        with requests.Session() as s:
            s.trust_env = False
            r = s.get(a.url + "/api/state", timeout=4)
            assert "application/json" in r.headers.get("Content-Type", "").lower(), (
                "Missing JSON content type"
            )

    @case("Mixed cart, weekend rates and trusted server pricing")
    def pricing(a, t):
        req = {
            **payload(
                items={"A": 2, "B": 1, "C": 2, "D": 1}, customer="  Andi & Lee  "
            ),
            "total": 1,
            "status": "returned",
            "version": 44,
        }
        b = a.add(req)
        booking(b, req, 1750)
        same(a.avail(), dict(A=0, B=0, C=1, D=0))
        booking(a.state()[0], req, 1750)

    @case("Leap day, 14-day limit and year boundary")
    def edges(a, t):
        for i, (d, e, price) in enumerate(
            [
                ("2028-02-29", "2028-03-01", 80),
                ("2026-01-01", "2026-01-15", 1200),
                ("2029-12-31", "2030-01-01", 80),
                ("2030-12-30", "2030-12-31", 80),
            ]
        ):
            req = payload("cal" + str(i), start=d, end=e)
            booking(a.add(req), req, price)

    @case("Strict dates and valid rental lengths")
    def dates(a, t):
        for i, (d, e) in enumerate(
            [
                ("2027-02-29", "2027-03-03"),
                ("2028-02-30", "2028-03-04"),
                ("2027-07-09", "2027-07-09"),
                ("2027-07-10", "2027-07-09"),
                ("2027-07-01", "2027-07-16"),
                ("2025-12-31", "2026-01-03"),
                ("2030-12-30", "2031-01-01"),
                ("2027-7-1", "2027-07-02"),
            ]
        ):
            err(a.add(payload("bad" + str(i), start=d, end=e), 400))
        err(a("GET", "/api/availability?start=2027-01-01&end=2027-01-18", status=400))
        same(a.state(), [])

    @case("Rejects empty, fractional, zero and unknown items")
    def quantities(a, t):
        for i, items in enumerate(
            [
                {},
                None,
                [],
                {"A": 0},
                {"C": 1.1},
                {"C": -1},
                {"C": "1"},
                {"A": True},
                {"B": 1, "E": 1},
            ]
        ):
            err(a.add({**payload("bad" + str(i)), "items": items}, 400))
        err(a.add(payload(items={"A": 3}), 409))
        same(a.state(), [])

    @case("Customer and booking key validation")
    def customer(a, t):
        for changes in [{"customer": x} for x in ("   ", None, 42, "t" * 61)] + [
            {"key": ""},
            {"key": 31},
            {"key": None},
        ]:
            err(a.add({**payload(), **changes}, 400))
        err(a.add({k: v for k, v in payload().items() if k != "key"}, 400))
        req = payload(customer=" " + ("x" * 60) + " ")
        booking(a.add(req), req, 280)

    @case("Malformed requests and missing records return JSON errors")
    def invalid(a, t):
        code, v = a.call("POST", "/api/bookings", '{"bad"', True)
        same(code, 400)
        err(v)
        err(a("PUT", "/api/bookings/987654", dict(**payload(), version=1), 404))
        err(
            a("POST", "/api/bookings/987654/status", dict(status="out", version=1), 404)
        )
        same(a.state(), [])

    @case("Replay ignores order of items and surrounding spaces")
    def replay(a, t):
        req = payload(items={"A": 2, "D": 1}, customer=" Jess ")
        b = a.add(req)
        again = a.add({**req, "customer": "Jess", "items": {"D": 1, "A": 2}}, 200)
        same(again["id"], b["id"])
        booking(again, req, 980)
        same(len(a.state()), 1)

    @case("Same key cannot change its original payload")
    def conflict(a, t):
        req = payload()
        a.add(req)
        for change in [
            dict(customer="Jo"),
            dict(items={"D": 1}),
            dict(end="2027-07-13"),
        ]:
            err(a.add({**req, **change}, 409))
        same(len(a.state()), 1)
        same(a.avail()["A"], 1)

    @case("Rejected cart is atomic and its key is reusable")
    def atomic(a, t):
        a.add(payload("taken", {"D": 1}))
        err(a.add(payload("try", {"A": 2, "C": 1, "D": 1}), 409))
        same(a.avail(), {**inventory, "D": 0})
        a.add(payload("try", {"A": 2}))
        same(len(a.state()), 2)

    @case("Back-to-back dates share the same machine")
    def adjacency(a, t):
        a.add(payload("a", {"B": 1}))
        a.add(payload("b", {"B": 1}, "2027-07-12", "2027-07-13"))
        same(a.avail("2027-07-13", "2027-07-14"), inventory)
        err(a.add(payload("z", {"B": 1}, "2027-07-11", "2027-07-13"), 409))

    @case("Uses daily peak rather than summing disjoint reservations")
    def peak(a, t):
        a.add(payload("first", {"A": 1, "C": 1}, end="2027-07-10"))
        a.add(payload("last", {"A": 1, "C": 2}, start="2027-07-11"))
        same(a.avail(), dict(A=1, B=1, C=1, D=1))
        a.add(payload("span", {"A": 1, "C": 1}))
        same(a.avail("2027-07-10", "2027-07-11"), dict(A=1, B=1, C=2, D=1))

    @case("One oversubscribed day blocks the entire range")
    def slice_conflict(a, t):
        a.add(payload("middle", {"C": 2}, "2027-07-10", "2027-07-11"))
        err(a.add(payload(items={"C": 2}), 409))
        same(a.avail()["C"], 1)
        same(a.avail(default, "2027-07-10"), inventory)

    @case("Edit excludes itself, changes dates and recalculates price")
    def edit(a, t):
        b = a.add(payload(items={"A": 2, "D": 1}))
        changes = dict(
            customer="Lane",
            start="2027-07-10",
            end="2027-07-13",
            items={"A": 2, "C": 2},
        )
        c = a.edit(b, changes)
        same(c["id"], b["id"])
        booking(c, changes, 980, 2)
        same(a.avail(default, "2027-07-10"), inventory)
        same(a.avail(), dict(A=0, B=1, C=1, D=1))

    @case("Failed reschedule preserves original order and stock")
    def failed(a, t):
        b = a.add(payload())
        a.add(payload("other", {"B": 1}, "2027-08-01", "2027-08-02"))
        err(
            a.edit(
                b,
                dict(start="2027-08-01", end="2027-08-05", items={"A": 1, "B": 1}),
                409,
            )
        )
        booking(next(x for x in a.state() if x["id"] == b["id"]), payload(), 280)
        same(a.avail()["A"], 1)
        same(a.avail("2027-08-01", "2027-08-05")["A"], 2)

    @case("Bad edit and outdated versions cannot overwrite changes")
    def stale(a, t):
        b = a.add(payload())
        err(a.edit(b, {"items": {}}, 400))
        err(a.edit(b, {"version": "1"}, 400))
        a.edit(b, {"customer": "Pat"})
        err(a.edit(b, {"customer": "Max"}, 409))
        err(a.move(b, "cancelled", 409))
        booking(a.state()[0], payload(customer="Pat"), 280, 2)

    @case("Checkout holds inventory and return releases it")
    def lifecycle(a, t):
        req = payload(items={"B": 1})
        b = a.add(req)
        c = a.move(b, "out")
        booking(c, req, 350, 2, "out")
        same(a.avail()["B"], 0)
        err(a.add({**req, "key": "second"}, 409))
        d = a.move(c, "returned")
        booking(d, req, 350, 3, "returned")
        same(a.avail(), inventory)
        a.add({**req, "key": "second"})
        same(len(a.state()), 2)

    @case("Terminal and illegal transitions are rejected")
    def terminal(a, t):
        b = a.add(payload())
        err(a.move(b, "returned", 409))
        c = a.move(b, "out")
        err(a.edit(c, {"items": {"A": 2}}, 409))
        err(a.move(c, "cancelled", 409))
        d = a.move(c, "returned")
        err(a.move(d, "out", 409))
        err(a.edit(d, {"customer": "Me"}, 409))
        same(a.state()[0]["version"], 3)

    @case("Cancellation restores stock once and keeps history")
    def cancel(a, t):
        req = payload(items={"A": 2, "B": 1, "C": 3, "D": 1})
        c = a.move(a.add(req), "cancelled")
        err(a.move(c, "cancelled", 409))
        err(a.edit(c, {"customer": "Lee"}, 409))
        booking(a.state()[0], req, 1960, 2, "cancelled")
        same(a.avail(), inventory)

    @case("Replay returns latest version after edit and cancellation")
    def replay_after_edit(a, t):
        req = payload()
        b = a.add(req)
        updates = {"customer": "Kit", "items": {"B": 1}}
        c = a.edit(b, updates)
        again = a.add(req, 200)
        booking(again, {**req, **updates}, 350, 2)
        err(a.add({**req, **updates}, 409))
        a.move(c, "cancelled")
        booking(a.add(req, 200), {**req, **updates}, 350, 3, "cancelled")
        same(len(a.state()), 1)

    @case("Cold restart retains records, stock and replay keys")
    def restart(a, t):
        path = t / "restart"
        req = payload(items={"B": 1})
        with serve(src, path) as first:
            b = first.add(req)
            first.move(b, "out")
        assert (path / "store.sqlite").read_bytes()[:15] == b"SQLite format 3", (
            "No SQLite database at DB_PATH"
        )
        with serve(src, path) as other:
            same(other.avail()["B"], 0)
            same(len(other.state()), 1)
            c = other.add(req, 200)
            same(c["id"], b["id"])
            booking(c, req, 350, 2, "out")

    @case("Two servers compete for one machine")
    def last(a, t):
        with serve(src, t) as b:
            requests0 = [
                (
                    a if i % 2 else b,
                    payload("race" + str(i), {"B": 1}, customer="Group " + str(i)),
                )
                for i in range(32)
            ]
            hits = parallel(
                [
                    lambda api=api, x=x: api.call("POST", "/api/bookings", x)
                    for api, x in requests0
                ]
            )
            codes = [s for s, _ in hits]
            same(sorted(codes), [201] + [409] * 31)
            same(len(a.state()), 1)
            same(b.avail()["B"], 0)
            return "1 booking and 31 conflicts from 32 simultaneous requests."

    @case("Duplicate retries across two servers create only one order")
    def duplicate(a, t):
        with serve(src, t) as b:
            hits = parallel(
                [
                    lambda s=s: s.call("POST", "/api/bookings", payload(items={"B": 1}))
                    for s in [a, b] * 12
                ]
            )
            same(sorted(s for s, _ in hits), [200] * 23 + [201])
            same(len({r["id"] for _, r in hits}), 1)
            same(len(a.state()), 1)
            same(b.avail()["B"], 0)
            return "1 new order and 23 successful replays."

    @case("Simultaneous staff edits have a single winner")
    def concurrent(a, t):
        with serve(src, t) as b:
            order = a.add(payload())
            path = "/api/bookings/" + str(order["id"])
            jobs = [
                lambda api=(a if i % 2 else b), i=i: api.call(
                    "PUT",
                    path,
                    dict(
                        customer="Team " + str(i),
                        start=default,
                        end="2027-07-12",
                        items={"A": 2},
                        version=1,
                    ),
                )
                for i in range(16)
            ]
            hits = parallel(jobs)
            same(sorted(s for s, _ in hits), [200] + [409] * 15)
            same(b.state()[0]["version"], 2)
            same(a.avail()["A"], 0)
            return "1 update and 15 stale revisions rejected."

    assert len(results) == 24, len(results)
    return results


if __name__ == "__main__":
    import sys

    for arg in sys.argv[1:]:
        p = Path(arg).resolve()
        print(p.parent.name, sum(v["ok"] for v in run(p, p.parent)), "of 24")
