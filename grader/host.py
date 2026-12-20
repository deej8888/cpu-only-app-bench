import contextlib
import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path

import requests

HOME = Path(__file__).resolve().parent
FILES = ("server.js", "index.html", "app.js", "style.css", "selftest.js")


def read(p):
    return p.read_text(encoding="utf-8")


def save(p, v):
    p.write_text(json.dumps(v, indent=2, ensure_ascii=False), encoding="utf8")


def get(p):
    return json.loads(read(p))


def copy(src, dest):
    dest.mkdir(exist_ok=True, parents=True)
    for f in FILES:
        if (src / f).is_file():
            shutil.copyfile(src / f, dest / f)


def precheck(src):
    if not (src / "server.js").is_file():
        raise ValueError("Missing server.js")
    for f in ("server.js", "app.js", "index.html", "style.css", "selftest.js"):
        p = src / f
        if not p.is_file():
            continue
        if p.is_symlink() or p.stat().st_size > 1000000:
            raise ValueError(f + " invalid file")
        js = read(p)
        if f == "server.js":
            if re.search(
                r'\b(?:process\.(?:binding|dlopen|getBuiltinModule)|eval\s*\(|child_process|worker_threads|fetch\s*\(|require\s*\(\s*[^\s"\x27]|import\s*\()',
                js,
            ):
                raise ValueError("Use only the specified builtins in server.js")
            imports = re.findall(r'require\s*\(\s*["\x27]([^"\x27]+)', js)
            if any(
                x.removeprefix("node:")
                not in {"fs", "fs/promises", "http", "sqlite", "url", "crypto", "path"}
                for x in imports
            ):
                raise ValueError("Use only the specified builtins in server.js")
        elif re.search(
            r'<(?:iframe|object|embed)\b|http-equiv=["\x27]?refresh|(?:src|href)\s*=\s*["\x27](?:https?:|file:|//)|window\.open\s*\(',
            js,
            re.I,
        ):
            raise ValueError("Keep all assets and requests local")


class Api:
    def __init__(self, addr):
        self.url = addr

    def call(self, method, path, obj=None, raw=False):
        with requests.Session() as s:
            s.trust_env = False
            r = s.request(
                method,
                self.url + path,
                timeout=8,
                allow_redirects=False,
                **(
                    {"data": obj, "headers": {"Content-Type": "application/json"}}
                    if raw
                    else {"json": obj}
                ),
            )
            try:
                value = r.json()
            except Exception:
                value = r.text[:130]
            return r.status_code, value

    def __call__(self, method, path, obj=None, status=200):
        code, v = self.call(method, path, obj)
        assert code == status, (
            f"{method} {path} expected HTTP {status}, got {code} {str(v)[:170]}"
        )
        return v

    def state(self):
        return self("GET", "/api/state")["bookings"]

    def add(self, req, status=201):
        return self("POST", "/api/bookings", req, status)

    def avail(self, start="2027-07-09", end="2027-07-12"):
        return self("GET", "/api/availability?start=" + start + "&end=" + end)[
            "available"
        ]

    def move(self, b, status, code=200):
        return self(
            "POST",
            "/api/bookings/" + str(b["id"]) + "/status",
            dict(version=b["version"], status=status),
            code,
        )

    def edit(self, b, changes, code=200):
        params = {k: b[k] for k in ("version", "items", "start", "end", "customer")}
        return self("PUT", "/api/bookings/" + str(b["id"]), {**params, **changes}, code)


@contextlib.contextmanager
def serve(src, data=None, logfile=None):
    precheck(src)
    with contextlib.ExitStack() as stack:
        tmp = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        app = tmp / "app"
        copy(src, app)
        database = Path(data or tmp / "storage")
        database.mkdir(exist_ok=True)
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        api = Api("http://127.0.0.1:" + str(port))
        env = {
            k: os.environ[k]
            for k in ("SystemRoot", "WINDIR", "PATH", "COMSPEC")
            if k in os.environ
        }
        env.update(
            PORT=str(port),
            DB_PATH=str(database / "store.sqlite"),
            TEMP=str(tmp),
            TMP=str(tmp),
        )
        wrapper = HOME / "isolate.cjs"
        cmd = [
            shutil.which("node"),
            "--permission",
            "--max-old-space-size=192",
            "--disable-warning=ExperimentalWarning",
            "--allow-fs-read=" + str(app),
            "--allow-fs-read=" + str(wrapper),
            "--allow-fs-read=" + str(database),
            "--allow-fs-write=" + str(database),
            "--require",
            str(wrapper),
            str(app / "server.js"),
        ]
        out = Path(logfile or tmp / "node.log")
        with out.open("wb") as f:
            p = subprocess.Popen(
                cmd,
                cwd=app,
                env=env,
                stdout=f,
                stderr=f,
                stdin=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            try:
                for n in range(100):
                    if p.poll() is not None:
                        raise RuntimeError(
                            "Startup error " + out.read_text(errors="replace")[:520]
                        )
                    try:
                        with socket.create_connection(("127.0.0.1", port), timeout=0.1):
                            break
                    except OSError:
                        time.sleep(0.05)
                else:
                    raise RuntimeError("No loopback server found")
                yield api
            finally:
                if p.poll() is None:
                    p.terminate()
                    p.wait(8)


@contextlib.contextmanager
def browser(api, width=1280, height=860):
    from playwright.sync_api import sync_playwright

    with sync_playwright() as pw:
        b = pw.chromium.launch(headless=True)
        try:
            c = b.new_context(
                viewport={"width": width, "height": height},
                service_workers="block",
                accept_downloads=False,
            )
            issues = []

            def route(r):
                if r.request.url.startswith(api.url + "/"):
                    r.continue_()
                else:
                    issues.append("External request blocked")
                    r.abort()

            c.route("**/*", route)
            c.route_web_socket("**/*", lambda ws: ws.close())
            page = c.new_page()
            page.set_default_timeout(2200)
            page.on("pageerror", lambda e: issues.append(str(e)[:140]))
            page.on("dialog", lambda d: d.dismiss())
            page.goto(api.url + "/", timeout=6500)
            page.wait_for_timeout(350)
            yield page, issues
        finally:
            b.close()
