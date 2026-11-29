"""Run inside a disposable desktop runtime image with Docker --network none."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
import urllib.request

ROOT = Path("/var/lib/opengtm-desktop")
CMD = "/opt/opengtm/engine.py"
if ROOT.exists():
    raise SystemExit("This smoke test requires an empty disposable runtime.")

def api(path, body=None, headers=None, port=43123, method=None):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}",
                                 data=json.dumps(body).encode() if body is not None else None,
                                 method=method, headers={"Content-Type": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=120) as response:
        return json.load(response)


def start():
    child = subprocess.Popen([CMD, "serve"], stdout=subprocess.DEVNULL)
    for _ in range(240):
        if child.poll() is not None:
            raise RuntimeError("Runtime exited before it was ready")
        if (ROOT / "ready").exists(): return child
        time.sleep(.25)
    raise RuntimeError("Runtime startup timed out")


def stop(child):
    subprocess.run([CMD, "stop"], check=True)
    child.wait(timeout=90)


engine = start()
try:
    keys = json.loads((ROOT / "keys.json").read_text())
    session = api("/auth/setup", {"username": "offline-review", "password": secrets.token_hex(20),
                                  "workspace_name": "Offline QA", "setup_token": keys["setup"]})
    auth = {"Authorization": "Bearer " + session["access_token"]}
    auth["X-Workspace-Id"] = api("/api/workspaces", headers=auth)["workspaces"][0]["id"]
    record = api("/api/records/company", {"company": {"name": "Offline Example", "domain": "offline.example"}}, auth)
    company_id = record.get("id") or record["company_id"]
    grant = api("/api/mcp/tokens", {"name": "Offline QA", "capabilities": ["records:read"]}, auth)
    request = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params":
               {"name": "get_company", "arguments": {"company_id": company_id}}}
    result = subprocess.run([CMD, "mcp"], input=grant["token"] + "\n" + json.dumps(request) + "\n",
                            text=True, capture_output=True, timeout=20, check=True)
    company = json.loads(json.loads(result.stdout)["result"]["content"][0]["text"])
    assert company["fields"]["domain"] == "offline.example", company
    api("/api/mcp/tokens/" + grant["id"], headers=auth, method="DELETE")
    denied = subprocess.run([CMD, "mcp"], input=grant["token"] + "\n", text=True, capture_output=True, timeout=20)
    assert denied.returncode != 0
    response = api("/v1/chat/completions", {"model": "opengtm-local", "max_tokens": 32, "temperature": 0,
                   "messages": [{"role": "user", "content": "Classify a company that sells office chairs. Give one industry."}]},
                   {"Authorization": "Bearer " + keys["model"]}, port=43131)
    print("Offline model reply:", response["choices"][0]["message"]["content"], flush=True)
    assert response["choices"][0]["message"]["content"].strip()
    # Mount the release bundle to exercise an existing runtime upgrade as well.
    bundle = Path("/bundle")
    if (bundle / "manifest.json").exists():
        meta = json.loads((bundle / "manifest.json").read_text())
        cmd = ["/usr/local/bin/python", bundle / "update-components.py", meta["sha256"], str(meta["bytes"]), meta["componentVersion"]]
        incomplete = subprocess.run(cmd, input=b"incomplete", capture_output=True)
        assert incomplete.returncode and engine.poll() is None
        with (bundle / "runtime.tar.gz").open("rb") as archive:
            subprocess.run(cmd, stdin=archive, check=True)
        engine.wait(timeout=30)
        assert list(Path("/opt").glob("opengtm-before-*/components/api"))
        engine = start()
        assert api("/api/records/company/" + company_id, headers=auth)["fields"]["name"] == "Offline Example"
    stop(engine)
    maintenance = ["/usr/local/bin/python", "/opt/opengtm/maintenance.py"]
    with tempfile.TemporaryFile() as archive:
        subprocess.run([*maintenance, "backup"], check=True, stdout=archive)
        archive.seek(0)
        # Simulate replacement media inside this disposable image.
        ROOT.rename(ROOT.with_name("original-qa-state"))
        subprocess.run([*maintenance, "restore"], check=True, stdin=archive)
    engine = start()
    assert (ROOT / "jobs-paused").is_file()
    restored = api("/api/records/company/" + company_id, headers=auth)
    assert restored["fields"]["domain"] == "offline.example"
    print("Offline setup, accepted Company read, MCP revocation, inference, and quarantined restore passed.")
finally:
    if engine.poll() is None: stop(engine)
