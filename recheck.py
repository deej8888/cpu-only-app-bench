"""Replay all functional tests with fresh databases and compare to the recorded results."""

import argparse
import sys

from verify import ROOT, read

sys.path.insert(0, str(ROOT / "grader"))
from grading import verify

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "model", choices=["muse", "qwen", "nemo", "all"], default="all", nargs="?"
    )
    args = parser.parse_args()
    failures = []
    for model in ["qwen", "nemo", "muse"] if args.model == "all" else [args.model]:
        print("Checking", model, flush=True)
        target = ROOT / "recheck" / model
        verify(ROOT / "apps" / model, target)
        for key in ["api", "ui"]:
            file = key + ".json"
            projection = lambda rows: [(v["name"], v["ok"]) for v in rows]
            if projection(read(target / file)) != projection(
                read(ROOT / "results" / model / file)
            ):
                failures.append(model + " " + key)
    if failures:
        sys.exit("Changed check outcomes in " + ", ".join(failures))
    print("All requested outcomes match the recorded results.")
