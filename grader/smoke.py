import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import time

from host import browser, copy, read, save, serve


def smoke(src, loc):
    result = []

    def report(name, test):
        try:
            test()
            result.append((name, True, ""))
        except Exception as e:
            result.append((name, False, str(e)[:360] or "Unexpected value"))

    def api_tests():
        with serve(src, logfile=loc / "api.log") as api:
            assert api.state() == [], "Initial state should be empty"
            assert api.avail() == dict(A=2, B=1, C=3, D=1), (
                "Initial availability incorrect"
            )
            payload = dict(
                customer=" Sam ",
                items={"A": 1, "C": 1},
                key="smoke",
                start="2027-07-09",
                end="2027-07-12",
            )
            book = api.add(payload)
            assert (
                book["customer"] == "Sam"
                and book["total"] == 490
                and book["status"] == "booked"
                and book["version"] == 1
            ), "Expected trimmed customer, total 490, booked, v1"
            assert api.add(payload, 200)["id"] == book["id"], "Replay changed booking"
            api.add({**payload, "key": "next", "items": {"A": 2}}, 409)
            assert api.avail()["A"] == 1, "Wrong stock"
            updated = api.edit(book, {"items": {"A": 2}})
            assert updated["total"] == 560 and updated["version"] == 2, (
                "Booking update failed"
            )
            api.move(updated, "cancelled")
            assert api.avail()["A"] == 2, "Cancel did not restore inventory"

    def ui():
        with (
            serve(src, logfile=loc / "ui.log") as api,
            browser(api, 360, 800) as (p, issues),
        ):
            assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1"), (
                "Phone page overflows"
            )
            p.locator("#customer").fill("Jo Lane")
            p.locator("#qty-A").fill("1")
            p.wait_for_timeout(260)
            assert "280" in p.locator("#quote").inner_text(), (
                "Expected Orbit Rush to cost $280 on default dates"
            )
            p.locator("#submit").click()
            p.locator("[data-booking]").first.wait_for()
            assert len(api.state()) == 1 and api.state()[0]["customer"] == "Jo Lane", (
                "No saved booking on server"
            )
            p.reload()
            p.locator("[data-booking]").first.wait_for()
            if issues:
                raise ValueError("Browser errors " + str(issues[:2]))

    def custom():
        with serve(src) as api, browser(api) as (p, issues):
            p.evaluate(
                "async()=>{await Promise.race([(async()=>{\n"
                + read(src / "selftest.js")
                + '\n})(),new Promise((_,reject)=>setTimeout(()=>reject(Error("selftest timeout")),9000))])}'
            )

    report("API", api_tests)
    if (src / "index.html").exists():
        report("Phone booking", ui)
        if (src / "selftest.js").exists():
            report("Selftest", custom)
    else:
        result.append(("UI", False, "index.html still needed"))
    return result


if __name__ == "__main__":
    src = Path.cwd()
    stage = src.parent / "runs" / str(time.time_ns())
    copy(src, stage)
    result = smoke(stage, stage)
    save(stage / "results.json", result)
    for k, ok, details in result:
        print("PASS" if ok else "FAIL", k, details)
    sys.exit(int(any(not ok for _, ok, _ in result)))
