import hashlib
import sys
from pathlib import Path

import grade_api
import grade_ui
from host import FILES, precheck, save


def hashes(project):
    return {
        f: hashlib.sha256((project / f).read_bytes()).hexdigest()
        for f in FILES
        if (project / f).is_file()
    }


def verify(src, dest):
    dest.mkdir(parents=True, exist_ok=True)
    before = hashes(src)
    precheck(src)
    api = grade_api.run(src, dest)
    ui = grade_ui.run(src, dest)
    assert hashes(src) == before
    summary = {"hashes": before, "api": sum(v["ok"] for v in api)}
    for cat in ("workflows", "access"):
        summary[cat] = sum(v["ok"] for v in ui if v["category"] == cat)
    summary["points"] = sum(summary[k] for k in ("api", "workflows", "access")) * 2
    save(dest / "evidence.json", summary)
    print(
        src.parent.name,
        src.name,
        summary["api"],
        summary["workflows"],
        summary["access"],
        summary["points"],
    )


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Use python grading.py source_folder results_folder")
    verify(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
