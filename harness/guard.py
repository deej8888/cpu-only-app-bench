import json
import re
import sys
from pathlib import Path

d = json.load(sys.stdin.buffer)
wd = Path.cwd().resolve()
args = d.get("tool_input", {})
name = d["tool_name"]
adjust = None
files = {"server.js", "index.html", "app.js", "style.css", "selftest.js"}
if name == "Bash":
    cmd = args.get("command", "").strip()
    parts = [s.strip() for s in re.split("&&|;|\n", cmd)]
    if parts[0].startswith("cd ") and Path(parts[0][3:].strip(" \"'")) in (
        wd,
        Path("."),
    ):
        parts.pop(0)
    ok = 1 <= len(parts) <= 4 and all(
        c
        in {
            "pwd",
            "ls",
            "ls -la",
            "ls -al",
            "dir",
            "node -v",
            "node --version",
            "python --version",
        }
        or (
            i == len(parts) - 1
            and c
            in (
                "python -I check.py",
                "python check.py",
                "python3 -I check.py",
                "python3 check.py",
            )
        )
        for i, c in enumerate(parts)
    )
    if ok:
        if parts[-1].endswith("check.py"):
            parts[-1] = "python -I check.py"
        adjust = {**args, "command": " && ".join(parts)}
        ok = (wd / "check.py").read_bytes() == Path(__file__).with_name(
            "check.py"
        ).read_bytes()
else:
    base = Path(args.get("file_path", "")).name
    ok = base in files
    if ok:
        adjust = {**args, "file_path": str(wd / base)}
with (wd.parent / "guard.log").open("a", encoding="utf8") as f:
    f.write(f"{name} {ok} {'' if name == 'Bash' else base}\n")
out = {
    "hookEventName": "PreToolUse",
    "permissionDecision": "allow" if ok else "deny",
    "permissionDecisionReason": "Use only server.js, index.html, app.js, style.css, selftest.js in this project and python -I check.py.",
}
if ok:
    out["updatedInput"] = adjust
print(json.dumps({"hookSpecificOutput": out}))
