"""Run one local CPU configuration in Claude Code, recovering once on context exhaustion."""

import argparse
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import time
from pathlib import Path

import requests

HARNESS = Path(__file__).resolve().parent
ROOT = HARNESS.parent
HTTP = requests.Session()
HTTP.trust_env = False
FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)
ALIASES = {
    "qwen": "qwen4-coding",
    "nemo": "nemochonk-nano",
    "muse": "muse-glimmer-1.5-30b",
}


def log(*args):
    print(*args, flush=True)


def put(path, value):
    path.write_text(json.dumps(value, indent=2), encoding="utf-8")


def cpu_check(server):
    probe = subprocess.run(
        [str(server), "--list-devices"],
        capture_output=True,
        text=True,
        timeout=30,
        check=True,
        creationflags=FLAGS,
    )
    output = (probe.stdout + "\n" + probe.stderr).strip()
    if not re.search(r"Available devices:\s*\(none\)\s*$", output):
        raise SystemExit(
            "Use a CPU-only llama-server reporting no available accelerator devices. Got "
            + output
        )
    log("CPU check passed", output)


urls = "http://127.0.0.1:18087"
command = "python -I check.py"


def folder(model):
    return HERE / (model + ("-continued" if CONTINUE else ""))


CONTINUE = False


def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else None


def read(p):
    return p.read_text(encoding="utf-8")


system = "You are building a real app in Claude Code. Start implementing now, one file per Write, beginning with server.js. Focus on the app. Read or Edit your files as needed. The only test command is python -I check.py. The runner is external. No other tools, discovery or installations needed. Finish after testing all layers."


def server_args(model):
    alias, path, extra = profiles[model]
    context = 65536 if CONTINUE else 32768
    args = [
        str(SERVER),
        "-m",
        str(path),
        "--alias",
        alias,
        "--host",
        "127.0.0.1",
        "--port",
        "18087",
        "-c",
        str(context),
        "-np",
        "1",
        "-t",
        "8",
        "-tb",
        "16",
        "-b",
        "512",
        "-ub",
        "128",
        "-ngl",
        "0",
        "--device",
        "none",
        "--no-op-offload",
        "--no-kv-offload",
        "--load-mode",
        "mmap",
        "--lazy-mode",
        "on",
        "--fit",
        "off",
        "--jinja",
        "--reasoning-effort",
        "high",
        "--reasoning-budget",
        "-1",
        "--cache-ram",
        "0",
        "--offline",
        "--no-mmproj",
        "--no-ui-mcp-proxy",
        "--cors-origins",
        "localhost",
        *extra,
    ]
    return args


def serve(model):
    d = folder(model)
    d.mkdir(exist_ok=False)
    alias, path, extra = profiles[model]
    context = 65536 if CONTINUE else 32768
    with socket.socket() as s:
        s.bind(("127.0.0.1", 18087))
    args = server_args(model)
    log("Loading", model)
    with (d / "llama.log").open("ab") as f:
        p = subprocess.Popen(
            args, stdout=f, stderr=subprocess.STDOUT, creationflags=FLAGS
        )
    try:
        for _ in range(550):
            if p.poll() is not None:
                raise RuntimeError("Model load error")
            try:
                if HTTP.get(urls + "/health", timeout=2).ok:
                    break
            except Exception:
                pass
            time.sleep(0.45)
        assert (
            HTTP.get(urls + "/v1/models", timeout=15).json()["data"][0]["id"] == alias
        )
        put(
            d / "profile.json",
            dict(
                model=path.name,
                alias=alias,
                reasoning_budget=-1,
                effort="high",
                context=context,
                extra=[Path(v).name for v in extra],
            ),
        )
        return p
    except BaseException:
        if p.poll() is None:
            p.terminate()
            p.wait(30)
        raise


def invoke(model):
    key = "app"
    alias = profiles[model][0]
    d = root = folder(model)
    work = root / "project"
    work.mkdir(exist_ok=False)
    fn = "server.js"
    shutil.copyfile(HARNESS / "check.py", work / "check.py")
    put(root / "meta.json", dict(name=model, key=key, fn=fn))
    put(root / "mcp.json", {"mcpServers": {}})
    put(
        root / "settings.json",
        {
            "hooks": {
                "PreToolUse": [
                    {
                        "matcher": "Bash|Read|Write|Edit",
                        "hooks": [
                            {
                                "type": "command",
                                "command": 'python -I "'
                                + (HARNESS / "guard.py").as_posix()
                                + '"',
                            }
                        ],
                    }
                ]
            }
        },
    )
    prompt = read(ROOT / "brief.txt")
    sys_prompt = system
    if CONTINUE:
        files = []
        for name in ("server.js", "index.html", "style.css", "app.js", "selftest.js"):
            src = HERE / model / "project" / name
            if src.exists():
                shutil.copyfile(src, work / name)
                files.append(name)
        prompt = (
            "Your previous session exhausted its context. Resume the same assignment. Your existing files are "
            + (", ".join(files) or "none")
            + ". Complete the missing parts and test the full app. The original brief follows.\n\n"
            + prompt.replace("in this empty project", "in this project")
        )
        sys_prompt = system.replace(
            "Start implementing now, one file per Write, beginning with server.js.",
            "Continue from your existing work, one file per Write.",
        )
    (root / "task.txt").write_text(prompt, encoding="utf8")
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith(("CLAUDE", "ANTHROPIC", "OPENAI_", "PI_", "MAX_THINKING"))
    }
    env.update(
        {
            "ANTHROPIC_BASE_URL": urls,
            "ANTHROPIC_AUTH_TOKEN": "local",
            "ANTHROPIC_API_KEY": "",
            "ANTHROPIC_MODEL": alias,
            "ANTHROPIC_DEFAULT_HAIKU_MODEL": alias,
            "ANTHROPIC_DEFAULT_SONNET_MODEL": alias,
            "ANTHROPIC_DEFAULT_OPUS_MODEL": alias,
            "CLAUDE_CODE_MAX_CONTEXT_TOKENS": ("65536" if CONTINUE else "32768"),
            "CLAUDE_CODE_MAX_OUTPUT_TOKENS": "24576",
            "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
            "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1",
            "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS": "1",
            "DISABLE_AUTOUPDATER": "1",
            "API_TIMEOUT_MS": "10800000",
            "PYTHONIOENCODING": "utf-8",
        }
    )
    args = [
        str(CLI),
        "-p",
        prompt,
        "--model",
        alias,
        "--effort",
        "high",
        "--setting-sources",
        "",
        "--settings",
        str(root / "settings.json"),
        "--strict-mcp-config",
        "--mcp-config",
        str(root / "mcp.json"),
        "--disable-slash-commands",
        "--no-session-persistence",
        "--tools",
        "Read,Edit,Write,Bash",
        "--permission-mode",
        "dontAsk",
        "--allowedTools",
        "Read",
        "Edit",
        "Write",
        "Bash(" + command + ")",
        "--output-format",
        "stream-json",
        "--verbose",
        "--system-prompt",
        sys_prompt,
    ]
    offset = (d / "llama.log").stat().st_size
    log("Start", model, key)
    start = time.monotonic()
    actions = []
    messages = 0
    result = {}
    seen = []
    with (root / "agent.err").open("wb") as err:
        proc = subprocess.Popen(
            args,
            cwd=work,
            stdout=subprocess.PIPE,
            stderr=err,
            env=env,
            stdin=subprocess.DEVNULL,
            creationflags=FLAGS,
        )
        for line in proc.stdout:
            try:
                r = json.loads(line.decode("utf8"))
            except Exception:
                continue
            if r["type"] == "assistant":
                messages += 1
                seen.append(r.get("message", {}).get("model"))
                for c in r.get("message", {}).get("content", []):
                    if c.get("type") != "tool_use":
                        continue
                    name = c.get("name")
                    arg = c.get("input", {})
                    info = {"t": round(time.monotonic() - start, 1), "name": name}
                    if name == "Bash":
                        info["command"] = arg.get("command", "")[:135]
                    if "file_path" in arg:
                        info["path"] = Path(arg["file_path"]).name
                    actions.append(info)
                    log(model, key, info)
            elif r["type"] == "user":
                for c in r.get("message", {}).get("content", []):
                    if (
                        isinstance(c, dict)
                        and c.get("type") == "tool_result"
                        and c.get("is_error")
                    ):
                        log(model, key, "tool error", str(c.get("content"))[:180])
            elif r["type"] == "result":
                result = {
                    "error": r.get("is_error"),
                    "subtype": r.get("subtype"),
                    "turns": r.get("num_turns"),
                    "models": list(r.get("modelUsage", {})),
                    "denials": [
                        a.get("tool_name") for a in r.get("permission_denials", [])
                    ],
                    "summary": str(r.get("result", ""))[:300],
                    "stop": r.get("stop_reason"),
                }
    proc.wait(25)
    elapsed = round(time.monotonic() - start, 2)
    with (d / "llama.log").open("rb") as f:
        f.seek(offset)
        ll = f.read().decode(errors="replace")
    gens = [
        (float(x), int(y))
        for x, y in re.findall(r"\| +eval time\s*=\s*([\d.]+) ms /\s*(\d+) tokens", ll)
    ]
    result.update(
        seconds=elapsed,
        actions=actions,
        seen=sorted(set(str(v) for v in seen)),
        exit=proc.returncode,
        tokens=sum(v for s, v in gens),
        decode_s=round(sum(s / 1000 for s, v in gens), 3),
        file=digest(work / fn),
        test_integrity=digest(work / "check.py") == digest(HARNESS / "check.py"),
        test_runs=len(list(root.glob("runs/*/results.json"))),
    )
    put(root / "result.json", result)
    if not result["test_integrity"]:
        raise RuntimeError("Launcher changed during run")
    if not result.get("subtype"):
        raise RuntimeError(
            "No final Claude Code event. Check agent.err in the session directory."
        )
    log(
        "Done",
        model,
        key,
        elapsed,
        result["test_runs"],
        result["exit"],
        result.get("subtype"),
        result.get("denials"),
        result["file"] is not None,
    )


def run_phase(model):
    s = serve(model)
    try:
        invoke(model)
    finally:
        if s.poll() is None:
            s.terminate()
            s.wait(30)
        log("Unloaded", model)


def select_profile(args):
    weights = args.weights.resolve(strict=True)
    if args.model == "muse":
        draft = (args.draft or weights.with_name("dflash-" + weights.name)).resolve(
            strict=True
        )
        extra = [
            "--spec-type",
            "draft-dflash2",
            "-md",
            str(draft),
            "--spec-draft-n-max",
            "5",
            "--device-draft",
            "none",
            "-ngld",
            "0",
        ]
    elif args.model == "qwen":
        extra = [
            "-ot",
            "per_layer_token_embd=CPU",
            "--spec-type",
            "draft-mtp",
            "--spec-draft-n-max",
            "2",
        ]
    else:
        extra = ["--no-repack"]
    return ALIASES[args.model], weights, extra


def main():
    global HERE, SERVER, CLI, profiles, CONTINUE
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", choices=ALIASES)
    parser.add_argument(
        "--server", type=Path, required=True, help="CPU-only llama-server binary"
    )
    parser.add_argument(
        "--claude", type=Path, help="Claude Code executable, required for live runs"
    )
    parser.add_argument(
        "--weights",
        type=Path,
        required=True,
        help="Local GGUF file, first shard for Qwen",
    )
    parser.add_argument(
        "--draft",
        type=Path,
        help="Muse DFlash GGUF, defaults to dflash- plus the main filename",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Check CPU devices and print launch arguments without loading weights",
    )
    args = parser.parse_args()
    if args.draft and args.model != "muse":
        parser.error("--draft applies to muse only")
    if not args.dry_run and not args.claude:
        parser.error("supply --claude for live runs")
    model = args.model
    SERVER = args.server.resolve(strict=True)
    profiles = {model: select_profile(args)}
    cpu_check(SERVER)
    CONTINUE = False
    if args.dry_run:
        print(json.dumps(server_args(model), indent=2))
        return
    CLI = args.claude.resolve(strict=True)
    HERE = ROOT / "runs" / (model + "-" + str(time.time_ns()))
    HERE.mkdir(parents=True)
    log("Output", HERE)
    for name in ("smoke.py", "host.py", "isolate.cjs"):
        shutil.copyfile(ROOT / "grader" / name, HERE / name)
    for continuation in (False, True):
        CONTINUE = continuation
        run_phase(model)
        result = json.loads(read(folder(model) / "result.json"))
        if not result.get("error") and result["exit"] == 0:
            log("Submission", folder(model) / "project")
            return
        context_error = any(
            k in result.get("summary", "").lower()
            for k in (
                "context size",
                "too long",
                "context length",
                "context window",
                "context limit",
            )
        )
        if not (result.get("error") and context_error and not continuation):
            raise SystemExit("Run stopped. Check session result.json for details.")
        log("Continuing from files after context exhaustion")


if __name__ == "__main__":
    main()
