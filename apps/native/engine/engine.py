#!/usr/local/bin/python
"""Private desktop runtime (WSL distribution or container). Only this process owns the service lifecycle."""
from contextlib import suppress
import fcntl
from http.client import HTTPException
import json
import os
from pathlib import Path
import pwd
import secrets
import signal
import subprocess
import sys
import time
from urllib.request import urlopen
from urllib.parse import urlsplit
from maintenance import apply_pending

ROOT = Path("/var/lib/opengtm-desktop")
BIN = Path("/opt/opengtm")
PG = Path("/usr/lib/postgresql/16/bin")
PORT = 43123
# A container runtime publishes the API on the host's loopback interface, so the API must
# accept connections on the container's own interface. Every other service stays on loopback.
BIND = os.environ.get("OPENGTM_ENGINE_BIND", "127.0.0.1")
ENV = {"PATH": "/app/.venv/bin:/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}
children = []
stopping = False


def directory(path, user, mode=0o700):
    path.mkdir(exist_ok=True)
    account = pwd.getpwnam(user)
    os.chown(path, account.pw_uid, account.pw_gid)
    path.chmod(mode)


def identity(user):
    account = pwd.getpwnam(user)
    return dict(user=account.pw_uid, group=account.pw_gid, extra_groups=[])


def keys():
    path = ROOT / "keys.json"
    if not path.exists():
        generated = {name: secrets.token_hex(32) for name in
                     ("secret", "database", "redis", "internal", "browser", "setup")}
        tmp = path.with_suffix(".new")
        tmp.write_text(json.dumps(generated))
        tmp.chmod(0o600)
        tmp.replace(path)
    return json.loads(path.read_text())


def launch(name, command, user, env):
    with (ROOT / (name + ".log")).open("ab") as log:
        child = subprocess.Popen(command, cwd="/", env=env, start_new_session=True,
                                 stdin=subprocess.DEVNULL, stdout=log, stderr=log, **identity(user))
    children.append((name, child))


def check():
    if stopping:
        raise InterruptedError()
    for name, child in children:
        if name != "inference" and child.poll() is not None:
            raise RuntimeError(f"{name} exited ({child.returncode}). See {ROOT}/{name}.log")


def wait_for(probe):
    until = time.monotonic() + 60
    while time.monotonic() < until:
        check()
        try:
            if probe():
                return
        # A probe of a port nothing listens on yet can connect to itself and read back its own request.
        except (OSError, HTTPException):
            pass
        time.sleep(0.25)
    raise RuntimeError("A service did not become ready in time")


def healthy(port, path):
    with urlopen(f"http://127.0.0.1:{port}{path}", timeout=1) as response:
        return response.status == 200


def environment(k):
    delivery = {}
    origin_file = ROOT / "outreach-origin"
    if origin_file.exists():
        origin = origin_file.read_text().strip()
        parts = urlsplit(origin)
        if parts.scheme != "https" or not parts.hostname or parts.username or parts.password or parts.query or parts.fragment or parts.path not in ("", "/"):
            raise ValueError("outreach-origin must contain the public HTTPS origin of this backend")
        delivery = {"AUTOMATIONS_ENABLED": "true", "OUTREACH_PUBLIC_BASE_URL": origin.rstrip("/")}
    if k.get("master"):
        # An imported server that set SECRETS_MASTER_KEY encrypted its workspace secrets with it.
        delivery["SECRETS_MASTER_KEY"] = k["master"]
    return dict(ENV, **delivery, APP_ENV="local", GO_ALL_NATIVE="true", PG_LEAD_STORE="true",
                LLM_DEFAULT_PROVIDER="custom_openai", CUSTOM_OPENAI_MODEL="opengtm-local",
                CUSTOM_OPENAI_BASE_URL="http://127.0.0.1:43131/v1", CUSTOM_OPENAI_API_KEY=k["model"],
                CUSTOM_OPENAI_HTTP_TIMEOUT="120",
                COPILOT_GO_ENABLED="true", GO_AI_BATCH_ENABLED="true", CREDENTIALS_SOURCE="local",
                API_ADDR=f"{BIND}:{PORT}", INTERNAL_API_URL=f"http://127.0.0.1:{PORT}",
                DATA_DIR=str(ROOT / "data"), REDIS_URL=f"redis://:{k['redis']}@127.0.0.1:43125",
                DATABASE_URL=f"postgresql://yupcha_runtime:{k['database']}@127.0.0.1:43124/postgres",
                SECRET_KEY=k["secret"], SETUP_TOKEN=k["setup"], INTERNAL_SERVICE_TOKEN=k["internal"],
                BROWSER_SERVICE_TOKEN=k["browser"], BROWSER_SERVICE_URL="http://127.0.0.1:43126",
                GO_WORKER_DEBUG_ADDR="127.0.0.1:43129", HOME="/home/opengtm")


def serve():
    ready = ROOT / "ready"
    ready.unlink(missing_ok=True)
    apply_pending()
    k = keys()
    if "model" not in k:
        k["model"] = secrets.token_hex(32)
        updated = ROOT / "keys.new"
        updated.write_text(json.dumps(k))
        updated.replace(ROOT / "keys.json")
    env = environment(k)
    for child, user in (("pg", "postgres"), ("socket", "postgres"), ("data", "opengtm"), ("redis", "redis")):
        directory(ROOT / child, user)
    data = ROOT / "pg"
    socket = ROOT / "socket"
    if not (data / "PG_VERSION").exists():
        subprocess.run([PG / "initdb", "-D", data, "--encoding=UTF8", "--locale=C.UTF-8",
                        "--auth-local=peer", "--auth-host=scram-sha-256"], cwd="/",
                       env=ENV, check=True, **identity("postgres"))
    launch("postgres", [PG / "postgres", "-D", data, "-h", "127.0.0.1", "-p", "43124",
                        "-k", socket], "postgres", ENV)
    wait_for(lambda: subprocess.run([PG / "pg_isready", "-h", socket, "-p", "43124"],
                                    stdout=subprocess.DEVNULL, **identity("postgres")).returncode == 0)
    migrate = dict(ENV, DATABASE_URL=f"postgresql:///postgres?host={socket}&port=43124",
                   YUPCHA_PROVISION_RUNTIME_ROLE="1", YUPCHA_RUNTIME_DB_PASSWORD=k["database"])
    subprocess.run([BIN / "opengtm-migrate", "up"], cwd="/", env=migrate, check=True, **identity("postgres"))
    redis_config = ROOT / "redis" / "redis.conf"
    redis_config.write_text(f'bind 127.0.0.1\nport 43125\nrequirepass {k["redis"]}\ndir {ROOT}/redis\n')
    os.chown(redis_config, pwd.getpwnam("redis").pw_uid, pwd.getpwnam("redis").pw_gid)
    redis_config.chmod(0o600)
    launch("redis", ["redis-server", str(redis_config)], "redis", ENV)
    launch("browser", ["/bin/sh", "/app/scripts/entrypoint.sh"], "root",
           dict(ENV, PLAYWRIGHT_BROWSERS_PATH="/ms-playwright", BROWSER_SERVICE_HOST="127.0.0.1",
                BROWSER_SERVICE_PORT="43126", BROWSER_PLAYWRIGHT_PORT="43127", BROWSER_SERVICE_TOKEN=k["browser"]))
    wait_for(lambda: healthy(43126, "/healthz"))
    model_key = ROOT / "inference.key"
    model_key.write_text(k["model"] + "\n")
    os.chown(model_key, pwd.getpwnam("inference").pw_uid, pwd.getpwnam("inference").pw_gid)
    model_key.chmod(0o400)
    # General assistant turns send the tool catalog alongside the system prompt.
    # Render tools with the model template and use the model's context window.
    launch("inference", [BIN / "ai/llama-server", "-m", BIN / "ai/model.gguf", "--alias", "opengtm-local",
                         "--host", "127.0.0.1", "--port", "43131", "--jinja", "--ctx-size", "0",
                         "--threads", "4", "--api-key-file", model_key], "inference", ENV)
    services = [("api", "api")]
    if not (ROOT / "jobs-paused").exists():
        services.extend([("worker", "worker"), ("scheduler", "opengtm-scheduler")])
    for name, exe in services:
        launch(name, [BIN / exe], "opengtm", env)
    wait_for(lambda: healthy(PORT, "/healthz") and healthy(43131, "/health"))
    ready.write_text(str(os.getpid()))
    try:
        while not stopping:
            check()
            time.sleep(0.5)
    finally:
        ready.unlink(missing_ok=True)


def stop_children():
    for name, child in reversed(children):
        if child.poll() is None:
            os.killpg(child.pid, signal.SIGINT if name == "postgres" else signal.SIGTERM)
            try:
                child.wait(timeout=35)
            except subprocess.TimeoutExpired:
                pass
        # Each service leads its own process group. End whatever is left in it: the Playwright server
        # outlives the browser service and would keep its port from the next start.
        with suppress(ProcessLookupError):
            os.killpg(child.pid, signal.SIGKILL)
        child.wait()


def shutdown(*_):
    global stopping
    stopping = True


def running():
    try:
        pid = int((ROOT / "ready").read_text())
        args = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
        return pid if os.fsencode(__file__) in args and b"serve" in args else None
    except (ValueError, OSError):
        return None


def main():
    os.umask(0o077)
    action = sys.argv[1] if len(sys.argv) == 2 else ""
    if BIND not in ("127.0.0.1", "0.0.0.0"):
        sys.exit("OPENGTM_ENGINE_BIND must be 127.0.0.1 or 0.0.0.0")
    if action == "serve":
        ROOT.mkdir(exist_ok=True)
        ROOT.chmod(0o711)
        lock = (ROOT / "engine.lock").open("a")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        for s in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            signal.signal(s, shutdown)
        try:
            serve()
        finally:
            stop_children()
            lock.close()
    elif action == "status":
        print("ready" if running() else "stopped")
    elif action == "stop":
        if pid := running():
            os.kill(pid, signal.SIGTERM)
            with (ROOT / "engine.lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
    elif action == "setup-token" and running():
        print(keys()["setup"])
    elif action == "mcp" and running():
        env = environment(keys())
        # Leave subsequent JSON-RPC frames untouched when replacing this process.
        with os.fdopen(os.dup(0), "rb", buffering=0) as stream:
            env["OPENGTM_MCP_TOKEN"] = stream.readline(1024).decode("ascii").strip()
        if not env["OPENGTM_MCP_TOKEN"]:
            sys.exit("Missing workspace MCP credential")
        user = pwd.getpwnam("opengtm")
        os.setgroups([])
        os.setgid(user.pw_gid)
        os.setuid(user.pw_uid)
        os.execve(BIN / "opengtm-mcp", ["opengtm-mcp"], env)
    else:
        sys.exit("Expected serve, status, stop, setup-token or mcp on a running engine")


if __name__ == "__main__":
    main()
