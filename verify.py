"""Check recorded totals and byte-for-byte evidence using only the standard library."""

import argparse
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def check(value, detail):
    if not value:
        raise ValueError(detail)


def check_weights(model, directory):
    profiles = read(ROOT / "docs" / "weights.json")
    profile = next(row for row in profiles if row["name"] == model)
    for artifact in profile["files"]:
        path = directory / artifact["filename"]
        check(path.stat().st_size == artifact["bytes"], path.name + " size")
        with path.open("rb") as handle:
            sha = hashlib.file_digest(handle, "sha256").hexdigest()
        check(sha == artifact["sha256"], path.name + " digest")
        print(path.name, "SHA-256 OK", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--weights",
        nargs=2,
        metavar=("MODEL", "DIRECTORY"),
        help="Also verify local GGUF files for qwen, muse or nemo (Python 3.11+)",
    )
    args = parser.parse_args()
    data = read(ROOT / "results.json")
    check(sorted(v["key"] for v in data) == ["muse", "nemo", "qwen"], "model list")
    for row in data:
        name = row["key"]
        folder = ROOT / "results" / name
        grade = read(folder / "evidence.json")
        check(grade == row["grade"], name + " totals")
        tests = [{**c, "category": "api"} for c in read(folder / "api.json")] + read(
            folder / "ui.json"
        )
        check(tests == row["tests"], name + " scenarios")
        for key, expected in [("api", 24), ("workflows", 16), ("access", 6)]:
            checks = [v["ok"] for v in tests if v["category"] == key]
            check(
                len(checks) == expected and sum(checks) == grade[key], name + " " + key
            )
        check(grade["points"] == 2 * sum(t["ok"] for t in tests), name + " automated")
        check(
            sum(row["visual"]["marks"]) + grade["points"] == row["score"],
            name + " design",
        )
        check(
            len(row["phases"]) == 2
            and abs(sum(p["seconds"] for p in row["phases"]) - row["seconds"]) < 0.02,
            name + " duration",
        )
        check(
            sum(p["tokens"] for p in row["phases"]) == row["tokens"],
            name + " generation count",
        )
        check(
            round(row["tokens"] / sum(p["decode_s"] for p in row["phases"]), 2)
            == row["rate"],
            name + " decode rate",
        )
        check(row["phases"][1]["files"] == grade["hashes"], name + " final files")
        for i, sub in enumerate(["first-session", "apps"]):
            phase = row["phases"][i]
            files = ROOT / sub / name
            actual = {
                f.name: hashlib.sha256(f.read_bytes()).hexdigest()
                for f in files.iterdir()
                if f.suffix in {".js", ".html", ".css"}
            }
            check(actual == phase["files"], name + " " + sub + " content changed")
        print(
            f"{name:5}  {grade['points']}/92 automated  +{row['design']} design   {row['time']}   hashes OK"
        )
    if args.weights:
        model, directory = args.weights
        if model not in {"qwen", "muse", "nemo"}:
            parser.error("Use qwen, muse or nemo for MODEL")
        check_weights(model, Path(directory))


if __name__ == "__main__":
    main()
