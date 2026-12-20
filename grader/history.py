"""Extra, unscored local history test using real API writes and a warm browser."""

import sys
import tempfile
import time
from datetime import date, timedelta
from pathlib import Path
from statistics import median

from grade_api import payload, same
from host import browser, save, serve


def run_history(src, dest):
    n = 1000
    stats = {"size": n, "runs": []}
    with tempfile.TemporaryDirectory() as tmp:
        db = Path(tmp)
        with serve(src, db) as api:
            for i in range(n):
                start = date(2027, 1, 1) + timedelta(days=i)
                req = payload(
                    f"work-{i}",
                    {"ACDB"[i % 4]: 1},
                    str(start),
                    str(start + timedelta(days=1)),
                    f"Booking {i:04d}",
                )
                api.add(req)
        with serve(src, db) as api, browser(api, 1280, 900) as (page, issues):
            same(len(api.state()), n)
            page.set_default_timeout(25000)

            def ready():
                page.wait_for_function(
                    """n=>{const rows=document.querySelectorAll('[data-booking]');return rows.length===n && !!rows[rows.length-1].offsetHeight}""",
                    arg=n,
                )

            ready()
            for search in ("Booking 0733", "Booking 0254", "Booking 0871"):
                start = time.perf_counter()
                page.reload(timeout=25000)
                ready()
                loaded = time.perf_counter()
                page.locator("#search").fill(search)
                page.wait_for_function(
                    """name=>{const a=[...document.querySelectorAll('[data-booking]')].filter(e=>e.offsetHeight>0);return a.length===1 && a[0].innerText.includes(name)}""",
                    arg=search,
                )
                found = time.perf_counter()
                stats["runs"].append(
                    {
                        "load_ms": round((loaded - start) * 1000),
                        "search_ms": round((found - loaded) * 1000),
                        "customer": search,
                    }
                )
            assert not issues, issues[:2]
    for k in ("load_ms", "search_ms"):
        stats[k] = median(t[k] for t in stats["runs"])
    save(dest / "history.json", stats)
    print(src.parent.name, stats)


if __name__ == "__main__":
    run_history(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
