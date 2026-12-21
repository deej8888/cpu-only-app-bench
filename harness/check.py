import pathlib
import subprocess
import sys

raise SystemExit(
    subprocess.call(
        [
            sys.executable,
            "-I",
            str(pathlib.Path(__file__).resolve().parents[2] / "smoke.py"),
        ]
    )
)
