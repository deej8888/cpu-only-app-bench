"""Supplemental, unscored field observations. Do not edit or feed back into submissions."""

import sys
from pathlib import Path

from grade_ui import Desk, one
from host import browser, save, serve


def detail(src, dest):
    notes = {}
    with serve(src) as a:
        first = one(a)
        with browser(a, 360, 800) as (p, issues):

            def below(sel):
                box = p.locator(sel).first.bounding_box()
                return max(0, round(box["y"] + box["height"] - 800))

            notes["scroll_to_create"] = below("#submit")
            notes["scroll_to_search"] = below("#search")
            notes["height"] = p.evaluate("document.documentElement.scrollHeight")
            notes["horizontal_pan"] = p.evaluate(
                """()=>Math.max(0,...Array.from(document.querySelectorAll('*')).filter(e=>getComputedStyle(e).overflowX.match(/auto|scroll/)).map(e=>e.scrollWidth-e.clientWidth))"""
            )
        with browser(a) as (p, issues):
            x = Desk(p, a, first, issues)
            x.action(first, "edit")
            x.fill("#customer", "Local draft")
            a.edit(first, {"customer": "Other desk"})
            x.click("#refresh")
            x.pause()
            before = x.value("#customer")
            notes["draft_after_refresh"] = before
            if before == "Local draft" and x.l("#submit").is_enabled():
                x.click("#submit")
                x.pause()
            notes["remote_change_kept"] = a.state()[0]["customer"] == "Other desk"
            notes["booking_count_after_refresh"] = len(a.state())
    save(dest / "observations.json", notes)
    print(src.parent.name, notes)


if __name__ == "__main__":
    detail(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
