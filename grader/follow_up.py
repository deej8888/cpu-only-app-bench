"""Extra staff workflows for the three unchanged app folders. Uses throwaway stores."""

import json
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "grader"))
from host import browser, serve


def review(project, scenario):
    with serve(project) as a, browser(a) as (p, issues):
        el = p.locator
        hold = []

        def delay(r):
            answer = r.fetch(timeout=5000)
            hold.append((r, answer))

        def snapshot():
            return {
                "saved": [v["customer"] for v in a.state()],
                "shown": el("[data-booking]:visible").count(),
                "quote": el("#quote").inner_text(),
                "qty": el("#qty-A").input_value(),
                "draft": el("#customer").input_value(),
                "revenue": el("#revenue").inner_text(),
                "error": el("#error").inner_text() if el("#error").is_visible() else "",
            }

        def wait_held():
            for _ in range(120):
                if hold:
                    return
                p.wait_for_timeout(30)
            raise RuntimeError("Expected an intercepted response")

        def finish():
            route, answer = hold.pop()
            route.fulfill(response=answer)

        if scenario == "slow_refresh":
            p.route("**/api/state", delay, times=1)
            el("#refresh").click()
            wait_held()
            assert hold[0][1].json()["bookings"] == []
        elif scenario == "typing":
            p.route("**/api/bookings", delay, times=1)
        elif scenario == "failed_read":
            p.route("**/api/state", lambda r: r.abort("failed"), times=1)
        elif scenario == "lost_then_new":
            p.route("**/api/bookings", delay, times=1)
        el("#customer").fill("First Client")
        el("#qty-A").fill("1")
        el("#qty-A").blur()
        start_quote = el("#quote").inner_text()
        el("#submit").click()
        out = {"initial_quote": start_quote}
        if scenario in ("typing", "lost_then_new"):
            wait_held()
            assert hold[0][1].status == 201
            if scenario == "typing":
                if el("#customer").is_editable():
                    el("#customer").fill("Next Client")
                    out["typed"] = el("#customer").input_value()
                finish()
            else:
                hold.pop()[0].abort("failed")
                el("#error").wait_for(state="visible")
                el("#customer").fill("Next Client")
                el("#submit").click()
        elif scenario == "slow_refresh":
            el("[data-booking]").first.wait_for(state="visible")
            p.wait_for_timeout(250)
            out["before_stale_refresh"] = snapshot()
            finish()
        p.wait_for_timeout(500)
        out["after"] = snapshot()
        assert not issues, issues
        return out


def summary(data):
    slow = data["slow_refresh"]["after"]
    typed = data["typing"]["after"]
    failed = data["failed_read"]["after"]
    other = data["lost_then_new"]["after"]
    return {
        "late_refresh": slow["shown"] == 1 and slow["revenue"] == "$280",
        "draft": typed["draft"] == "Next Client",
        "read_failure": failed["shown"] == 1 and failed["revenue"] == "$280",
        "different_customer": sorted(other["saved"]) == ["First Client", "Next Client"],
        "quote_cleared": slow["qty"] == "0" and slow["quote"] != "$280",
    }


if __name__ == "__main__":
    dest = root / "recheck" / "follow-up"
    dest.mkdir(parents=True, exist_ok=True)
    for model in sys.argv[1:] or ["qwen", "muse", "nemo"]:
        path = (
            root / "apps" / model
            if model in ("qwen", "muse", "nemo")
            else Path(model).resolve()
        )
        result = {
            case: review(path, case)
            for case in ("slow_refresh", "typing", "failed_read", "lost_then_new")
        }
        print(path.name, summary(result), flush=True)
        (dest / (path.name + ".json")).write_text(
            json.dumps(result, indent=2), encoding="utf8"
        )
