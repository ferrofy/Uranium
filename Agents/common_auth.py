import argparse
import datetime
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

CREATE_NO_WINDOW = 0x08000000
STARTF_USESHOWWINDOW = 0x00000001
SW_HIDE = 0

ANSI_RE = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])")
EMAIL_RE = re.compile(r"[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}")
CMD_META_RE = re.compile(r'[\r\n\x00"&|<>^%!]')
NOT_SIGNED_IN_RE = re.compile(
    r"not (logged|signed) in|not authenticated|unauthenticated|login required|"
    r"please (sign|log) in|\"account\"\s*:\s*null|\"loggedIn\"\s*:\s*false|"
    r"\"isAuthenticated\"\s*:\s*false|no (active )?account",
    re.I,
)
SECRET_PATTERNS = [
    (re.compile(r"(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}", re.I), r"\1[REDACTED]"),
    (re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b"), "[REDACTED]"),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b"), "[REDACTED]"),
    (re.compile(r"\bsk-[A-Za-z0-9_-]{16,}\b"), "[REDACTED]"),
    (re.compile(r"\bAIza[A-Za-z0-9_-]{20,}\b"), "[REDACTED]"),
    (re.compile(r"\bya29\.[A-Za-z0-9._-]{16,}\b"), "[REDACTED]"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "[REDACTED]"),
    (re.compile(r"([?&](?:token|code|key|secret|api_key|access_token)=)[^&\s\"'<>]+", re.I), r"\1[REDACTED]"),
    (re.compile(r"((?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|token)\s*[:=]\s*[\"']?)[^\s\"',;}\]]{6,}", re.I), r"\1[REDACTED]"),
]

PROVIDERS = {
    "codex": {
        "name": "Codex",
        "method": "browser",
        "cmd": "codex",
        "pkg": "OpenAI.Codex",
        "desktopRel": None,
        "downloadUrl": "https://developers.openai.com/codex/cli/",
    },
    "agy": {
        "name": "Antigravity",
        "method": "browser",
        "cmd": "agy",
        "pkg": "Google.AntigravityCLI",
        "desktopRel": "antigravity/Antigravity.exe",
        "downloadUrl": "https://antigravity.google/docs/cli/",
    },
    "github": {
        "name": "GitHub Copilot",
        "method": "system",
        "cmd": "copilot",
        "pkg": "GitHub.Copilot",
        "desktopRel": "GitHub Copilot/github.exe",
        "downloadUrl": "https://docs.github.com/en/copilot/how-tos/copilot-cli",
    },
    "kiro": {
        "name": "Kiro",
        "method": "system",
        "cmd": "kiro-cli",
        "pkg": "Amazon.Kiro",
        "desktopRel": "Kiro/Kiro.exe",
        "downloadUrl": "https://kiro.dev/docs/cli/",
    },
}


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def redact_secrets(text):
    out = str(text or "")
    for pattern, repl in SECRET_PATTERNS:
        out = pattern.sub(repl, out)
    return out


def clean_text(value):
    if value is None:
        return ""
    return ANSI_RE.sub("", str(value)).replace("\u200b", "").replace("\ufeff", "").strip()


def extract_email(text):
    m = EMAIL_RE.search((text or "")[:16384])
    return m.group(0).lower() if m else ""


def hidden_startupinfo():
    if os.name != "nt":
        return None
    si = subprocess.STARTUPINFO()
    si.dwFlags |= STARTF_USESHOWWINDOW
    si.wShowWindow = SW_HIDE
    return si


def hidden_flags():
    return CREATE_NO_WINDOW if os.name == "nt" else 0


def system32_exe(name):
    root = os.environ.get("SystemRoot") or r"C:\Windows"
    return str(Path(root) / "System32" / name)


def kill_process_tree(proc):
    if proc is None or proc.poll() is not None:
        return
    if os.name == "nt":
        try:
            subprocess.run(
                [system32_exe("taskkill.exe"), "/pid", str(proc.pid), "/t", "/f"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                stdin=subprocess.DEVNULL,
                timeout=5,
                startupinfo=hidden_startupinfo(),
                creationflags=hidden_flags(),
                check=False,
            )
            if proc.poll() is not None:
                return
        except Exception:
            pass
    try:
        proc.kill()
    except Exception:
        pass


def clean_env():
    env = os.environ.copy()
    env["NO_COLOR"] = "1"
    env.pop("ELECTRON_RUN_AS_NODE", None)
    return env


def is_blocked_path(raw_path):
    low = str(raw_path).lower().replace("/", "\\")
    return "copilot-shim" in low or ".codex\\plugins" in low


def find_cli(provider):
    cfg = PROVIDERS[provider]
    cmd = cfg["cmd"]
    home = Path.home()
    local_app = os.environ.get("LOCALAPPDATA") or str(home)
    app_data = os.environ.get("APPDATA") or str(home)
    prog_files = os.environ.get("ProgramFiles") or r"C:\Program Files"
    programs = Path(local_app) / "Programs"
    dirs = [
        home / ".local" / "bin",
        Path(local_app) / "agy" / "bin",
        Path(local_app) / "Microsoft" / "WinGet" / "Links",
        programs / "Kiro CLI" / "bin",
        Path(local_app) / "GitHubCopilotCLI",
        Path(local_app) / "Kiro-Cli",
        Path(prog_files) / "Kiro-Cli",
        home / ".kiro" / "bin",
    ]
    if provider == "codex":
        dirs.insert(
            0,
            Path(app_data)
            / "npm"
            / "node_modules"
            / "@openai"
            / "codex"
            / "node_modules"
            / "@openai"
            / "codex-win32-x64"
            / "vendor"
            / "x86_64-pc-windows-msvc"
            / "bin",
        )
    if os.name == "nt":
        winget_root = Path(local_app) / "Microsoft" / "WinGet" / "Packages"
        if winget_root.is_dir():
            prefix = cfg["pkg"] + "_"
            try:
                for entry in winget_root.iterdir():
                    if entry.is_dir() and entry.name.startswith(prefix):
                        dirs.append(entry)
            except OSError:
                pass
    for part in (os.environ.get("PATH") or "").split(os.pathsep):
        if not part:
            continue
        p = Path(part)
        if not p.is_absolute():
            continue
        if is_blocked_path(part):
            continue
        dirs.append(p)
    exts = [".exe", ".cmd", ".bat", ".ps1", ""] if os.name == "nt" else [""]
    for d in dirs:
        if not d.is_absolute() or not d.is_dir():
            continue
        for ext in exts:
            cand = d / (cmd + ext)
            if cand.is_file() and not is_blocked_path(cand):
                if os.name != "nt" and not os.access(cand, os.X_OK):
                    continue
                return str(cand)
    return None


def is_desktop_installed(provider):
    rel = PROVIDERS[provider]["desktopRel"]
    if not rel:
        return False
    local_app = os.environ.get("LOCALAPPDATA") or str(Path.home())
    return (Path(local_app) / "Programs" / rel).is_file()


def wrap_invocation(cli_path, args):
    if "\x00" in cli_path or "\r" in cli_path or "\n" in cli_path:
        raise ValueError("Invalid CLI path.")
    low = cli_path.lower()
    if os.name == "nt" and (low.endswith(".cmd") or low.endswith(".bat")):
        if CMD_META_RE.search(cli_path):
            raise ValueError("Unsafe characters in batch CLI path.")
        for arg in args:
            if CMD_META_RE.search(str(arg)):
                raise ValueError("Unsafe characters in batch CLI arguments.")
        cmd_exe = system32_exe("cmd.exe")
        inner = subprocess.list2cmdline([cli_path, *args])
        return f'"{cmd_exe}" /d /s /c "{inner}"'
    if os.name == "nt" and low.endswith(".ps1"):
        ps_exe = str(Path(os.environ.get("SystemRoot") or r"C:\Windows") / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe")
        return [
            ps_exe,
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            cli_path,
            *args,
        ]
    return [cli_path, *args]


def run_silent(provider, cli_path, args, timeout=15):
    try:
        cmd = wrap_invocation(cli_path, args)
    except Exception as exc:
        return -1, "", "", str(exc)
    env = clean_env()
    if provider == "agy":
        env.pop("GEMINI_API_KEY", None)
        env.pop("AGY_ADC_AUTH", None)
    proc = None
    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            stdin=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=env,
            startupinfo=hidden_startupinfo(),
            creationflags=hidden_flags(),
        )
        out, err = proc.communicate(timeout=timeout)
        return proc.returncode, clean_text(out), clean_text(err), None
    except subprocess.TimeoutExpired:
        kill_process_tree(proc)
        try:
            proc.wait(timeout=2)
        except Exception:
            pass
        return -1, "", "", "timeout"
    except Exception as exc:
        kill_process_tree(proc)
        return -1, "", "", str(exc)


def read_auth_state(data_dir):
    if not data_dir:
        return {}
    path = Path(data_dir) / "auth.json"
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def write_auth_state(data_dir, payload):
    if not data_dir:
        return
    folder = Path(data_dir)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / "auth.json"
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=str(folder),
            prefix="auth.",
            suffix=".tmp",
            delete=False,
        ) as handle:
            tmp_path = handle.name
            handle.write(json.dumps(payload, indent=2))
            handle.flush()
            os.fsync(handle.fileno())
        if os.name != "nt":
            try:
                os.chmod(tmp_path, 0o600)
            except OSError:
                pass
        for attempt in range(4):
            try:
                os.replace(tmp_path, str(path))
                tmp_path = None
                break
            except PermissionError:
                if attempt == 3:
                    raise
                time.sleep(0.05)
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def github_rpc_status(cli_path, timeout=12):
    try:
        cmd = wrap_invocation(cli_path, ["--headless", "--no-auto-update", "--stdio"])
    except Exception:
        return "error", ""
    proc = None
    timer = None
    try:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=clean_env(),
            startupinfo=hidden_startupinfo(),
            creationflags=hidden_flags(),
        )
        timer = threading.Timer(timeout, lambda: kill_process_tree(proc))
        timer.daemon = True
        timer.start()
        body = json.dumps({"jsonrpc": "2.0", "method": "auth.getStatus", "id": 1, "params": {}}).encode("utf-8")
        frame = f"Content-Length: {len(body)}\r\n\r\n".encode("ascii") + body
        proc.stdin.write(frame)
        proc.stdin.flush()
        buf = b""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            chunk = proc.stdout.read1(4096) if hasattr(proc.stdout, "read1") else proc.stdout.read(256)
            if not chunk:
                break
            buf += chunk
            if len(buf) > 2_000_000:
                return "error", ""
            while b"\r\n\r\n" in buf:
                head, rest = buf.split(b"\r\n\r\n", 1)
                m = re.search(rb"(?:^|\r\n)Content-Length:\s*(\d+)(?:\r\n|$)", head, re.I)
                if not m:
                    return "error", ""
                size = int(m.group(1))
                if size <= 0 or size > 2_000_000:
                    return "error", ""
                if len(rest) < size:
                    break
                msg_raw = rest[:size]
                buf = rest[size:]
                msg = json.loads(msg_raw.decode("utf-8", errors="replace"))
                if not isinstance(msg, dict):
                    return "error", ""
                if msg.get("id") == 1:
                    if msg.get("error"):
                        return "error", ""
                    result = msg.get("result")
                    if not isinstance(result, dict):
                        return "signed_out", ""
                    if result.get("isAuthenticated"):
                        return "signed_in", str(result.get("login") or "GitHub account")
                    return "signed_out", ""
        return "error", ""
    except Exception:
        return "error", ""
    finally:
        if timer is not None:
            timer.cancel()
        if proc is not None:
            try:
                proc.stdin.close()
            except Exception:
                pass
            kill_process_tree(proc)
            try:
                proc.wait(timeout=2)
            except Exception:
                pass


def probe_status(provider, cli_path, timeout=15):
    if not cli_path:
        return "missing", "", ""
    if provider == "github":
        state, account = github_rpc_status(cli_path, min(timeout, 12))
        return state, account, ""
    if provider == "codex":
        rc, out, err, run_err = run_silent(provider, cli_path, ["login", "status"], timeout)
        combined = (out + "\n" + err).strip()
        if run_err:
            return "error", "", run_err
        if rc == 0 and combined and not NOT_SIGNED_IN_RE.search(combined):
            return "signed_in", extract_email(combined) or "Codex account", combined
        if NOT_SIGNED_IN_RE.search(combined):
            return "signed_out", "", combined
        return "error", "", combined
    if provider == "agy":
        rc, out, err, run_err = run_silent(provider, cli_path, ["login", "--status"], timeout)
        combined = (out + "\n" + err).strip()
        if run_err:
            return "error", "", run_err
        if re.search(r"signed in as", combined, re.I) and not NOT_SIGNED_IN_RE.search(combined):
            return "signed_in", extract_email(combined) or "Google account", combined
        if NOT_SIGNED_IN_RE.search(combined):
            return "signed_out", "", combined
        return "error", "", combined
    if provider == "kiro":
        rc, out, err, run_err = run_silent(provider, cli_path, ["whoami", "--format", "json"], timeout)
        combined = (out + "\n" + err).strip()
        if run_err:
            return "error", "", run_err
        if out:
            try:
                data = json.loads(out)
                if isinstance(data, dict):
                    if data.get("isAuthenticated") is False or data.get("loggedIn") is False:
                        return "signed_out", "", combined
                    account = (
                        data.get("email")
                        or data.get("account")
                        or data.get("accountType")
                        or data.get("provider")
                        or ""
                    )
                    if account:
                        return "signed_in", str(data.get("email") or extract_email(out) or "Kiro account"), combined
                    if rc == 0:
                        return "signed_out", "", combined
            except Exception:
                pass
        if NOT_SIGNED_IN_RE.search(combined):
            return "signed_out", "", combined
        if rc == 0 and combined:
            return "signed_in", extract_email(combined) or "Kiro account", combined
        return "error", "", combined
    return "error", "", "unknown provider"


def build_result(
    provider,
    agent_id,
    action,
    cli_path,
    desktop_installed,
    signed_in,
    status,
    account,
    explicit_logged_out,
    preserved,
    last_verified_at,
    message,
    ok=True,
):
    cfg = PROVIDERS[provider]
    return {
        "ok": ok,
        "provider": provider,
        "agentId": agent_id,
        "action": action,
        "installed": bool(cli_path or desktop_installed),
        "cliInstalled": bool(cli_path),
        "cliPath": cli_path,
        "desktopInstalled": bool(desktop_installed),
        "signedIn": bool(signed_in),
        "status": status,
        "account": account or "",
        "method": cfg["method"],
        "authMethod": cfg["method"],
        "explicitLoggedOut": bool(explicit_logged_out),
        "preserved": bool(preserved),
        "lastVerifiedAt": last_verified_at or now_iso(),
        "downloadUrl": cfg["downloadUrl"],
        "message": message,
    }


def login_args(provider, method):
    if provider == "codex":
        return ["login"]
    if provider == "agy":
        return ["login"]
    if provider == "github":
        return ["login", "--web-flow"] if method in ("web", "browser") else ["login", "--device-code"]
    if provider == "kiro":
        return ["login"]
    return ["login"]


def logout_args(provider):
    if provider == "codex":
        return ["logout"]
    if provider == "agy":
        return ["logout"]
    if provider == "kiro":
        return ["logout"]
    return None


def handle_check(provider, agent_id, data_dir, timeout):
    cli_path = find_cli(provider)
    desktop = is_desktop_installed(provider)
    existing = read_auth_state(data_dir)
    if existing.get("explicitLoggedOut"):
        return build_result(
            provider,
            agent_id,
            "check",
            cli_path,
            desktop,
            False,
            "logged_out",
            "",
            True,
            True,
            existing.get("lastVerifiedAt") or now_iso(),
            "Logged out by user.",
        )
    prev_signed = bool(existing.get("signedIn"))
    prev_account = str(existing.get("account") or "")
    prev_verified = existing.get("lastVerifiedAt") or ""
    if not cli_path:
        if prev_signed:
            return build_result(
                provider,
                agent_id,
                "check",
                None,
                desktop,
                True,
                "signed_in",
                prev_account,
                False,
                True,
                prev_verified,
                "Preserved existing sign-in.",
            )
        status = "desktop_only" if desktop else "missing"
        msg = "CLI not found; desktop app detected." if desktop else "Not installed."
        return build_result(
            provider,
            agent_id,
            "check",
            None,
            desktop,
            False,
            status,
            "",
            False,
            False,
            now_iso(),
            msg,
        )
    state, account, detail = probe_status(provider, cli_path, timeout)
    if state == "signed_in":
        ts = now_iso()
        res = build_result(
            provider,
            agent_id,
            "check",
            cli_path,
            desktop,
            True,
            "signed_in",
            account or prev_account,
            False,
            False,
            ts,
            "Signed in.",
        )
        write_auth_state(data_dir, res)
        return res
    if prev_signed:
        return build_result(
            provider,
            agent_id,
            "check",
            cli_path,
            desktop,
            True,
            "signed_in",
            prev_account,
            False,
            True,
            prev_verified or now_iso(),
            "Preserved existing sign-in.",
        )
    if state == "signed_out":
        return build_result(
            provider,
            agent_id,
            "check",
            cli_path,
            desktop,
            False,
            "signed_out",
            "",
            False,
            False,
            now_iso(),
            "Not signed in.",
        )
    return build_result(
        provider,
        agent_id,
        "check",
        cli_path,
        desktop,
        False,
        "unknown",
        "",
        False,
        False,
        now_iso(),
        redact_secrets(clean_text(detail))[:240] if detail else "Could not verify sign-in.",
    )


def handle_signin(provider, agent_id, data_dir, method, timeout):
    cfg = PROVIDERS[provider]
    cli_path = find_cli(provider)
    desktop = is_desktop_installed(provider)
    existing = read_auth_state(data_dir)
    if not cli_path:
        return build_result(
            provider,
            agent_id,
            "signin",
            None,
            desktop,
            False,
            "missing",
            "",
            False,
            False,
            now_iso(),
            f"{cfg['name']} CLI is not installed.",
            ok=False,
        )
    if cfg["method"] == "system" and not existing.get("explicitLoggedOut"):
        state, account, _ = probe_status(provider, cli_path, min(timeout, 15))
        if state == "signed_in":
            res = build_result(
                provider,
                agent_id,
                "signin",
                cli_path,
                desktop,
                True,
                "signed_in",
                account or str(existing.get("account") or ""),
                False,
                False,
                now_iso(),
                "Connected to existing system sign-in.",
            )
            write_auth_state(data_dir, res)
            return res
        if existing.get("signedIn"):
            return build_result(
                provider,
                agent_id,
                "signin",
                cli_path,
                desktop,
                True,
                "signed_in",
                str(existing.get("account") or ""),
                False,
                True,
                existing.get("lastVerifiedAt") or now_iso(),
                "Preserved existing sign-in.",
            )
    rc, out, err, run_err = run_silent(provider, cli_path, login_args(provider, method), timeout)
    state, account, detail = probe_status(provider, cli_path, 15)
    if state == "signed_in":
        res = build_result(
            provider,
            agent_id,
            "signin",
            cli_path,
            desktop,
            True,
            "signed_in",
            account,
            False,
            False,
            now_iso(),
            "Sign-in completed.",
        )
        write_auth_state(data_dir, res)
        return res
    msg = run_err or err or out or detail or f"Sign-in did not complete (exit {rc})."
    return build_result(
        provider,
        agent_id,
        "signin",
        cli_path,
        desktop,
        False,
        "signed_out",
        "",
        False,
        False,
        now_iso(),
        redact_secrets(clean_text(msg))[:300],
        ok=False,
    )


def handle_logout(provider, agent_id, data_dir, run_global, timeout):
    cli_path = find_cli(provider)
    desktop = is_desktop_installed(provider)
    if run_global and cli_path:
        largs = logout_args(provider)
        if largs:
            run_silent(provider, cli_path, largs, min(timeout, 20))
    res = build_result(
        provider,
        agent_id,
        "logout",
        cli_path,
        desktop,
        False,
        "logged_out",
        "",
        True,
        False,
        now_iso(),
        "Signed out.",
    )
    write_auth_state(data_dir, res)
    return res


def run_cli(provider, default_agent_id):
    parser = argparse.ArgumentParser(add_help=True)
    parser.add_argument("--action", choices=["check", "signin", "logout"], default="check")
    parser.add_argument("--agent-id", default=default_agent_id)
    parser.add_argument("--data-dir", default="")
    parser.add_argument("--method", default="")
    parser.add_argument("--timeout", type=int, default=0)
    parser.add_argument("--global", dest="run_global", action="store_true")
    args = parser.parse_args()
    if sys.platform == "win32" and (default_agent_id.endswith("_Agent_2") or args.agent_id.endswith("_Agent_2")):
        parser.error("Account 2 requires WSL. Use Account 2 Login in Uranium Setup.")
    default_timeout = 180 if args.action == "signin" else 15
    timeout = args.timeout if args.timeout > 0 else default_timeout
    if args.action == "check":
        result = handle_check(provider, args.agent_id, args.data_dir, timeout)
    elif args.action == "signin":
        result = handle_signin(provider, args.agent_id, args.data_dir, args.method, timeout)
    else:
        result = handle_logout(provider, args.agent_id, args.data_dir, args.run_global, timeout)
    sys.stdout.write(json.dumps(result) + "\n")
    return 0 if result.get("ok") else 1
