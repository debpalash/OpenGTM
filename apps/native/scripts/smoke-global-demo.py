"""Run inside a fresh desktop runtime with Docker --network none. Exercises the production API and worker."""
import concurrent.futures
import email
from email import policy
import json
import os
from pathlib import Path
import queue
import secrets
import socketserver
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from uuid import UUID

sys.path.insert(0, "/opt/opengtm")
import engine

origin = "http://127.0.0.1:43123"
inbox = queue.Queue()
recipient = "reviewer@example.test"


class Mailbox(socketserver.StreamRequestHandler):
    def handle(self):
        self.wfile.write(b"220 localhost ready\r\n")
        while line := self.rfile.readline():
            cmd = line.split(maxsplit=1)[0].upper()
            if cmd == b"EHLO":
                response = b"250-localhost\r\n250 AUTH PLAIN"
            elif cmd == b"AUTH":
                response = b"235 authenticated"
            elif cmd == b"RCPT" and recipient.encode() not in line:
                response = b"550 test mailbox only"
            elif cmd == b"DATA":
                self.wfile.write(b"354 end with dot\r\n")
                chunks = []
                while (part := self.rfile.readline()) not in (b".\r\n", b""):
                    chunks.append(part.removeprefix(b".") if part.startswith(b"..") else part)
                inbox.put(email.message_from_bytes(b"".join(chunks), policy=policy.default))
                response = b"250 stored"
            elif cmd == b"QUIT":
                self.wfile.write(b"221 bye\r\n")
                break
            else:
                response = b"250 OK"
            self.wfile.write(response + b"\r\n")


def api(path, method="GET", body=None, headers=None):
    req = urllib.request.Request(origin + path, method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=50) as res:
            return json.load(res)
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"{method} {path.partition('?')[0]} returned {exc.code}: {exc.read()[:250]!r}") from None


def exercise():
    session = api("/auth/setup", "POST", {"username":"demo-review","password":secrets.token_hex(20),
                  "setup_token": engine.keys()["setup"], "workspace_name":"Private workspace"})
    auth = {"Authorization": "Bearer " + session["access_token"]}
    main = api("/api/workspaces", headers=auth)["workspaces"][0]["id"]
    install = lambda: api("/api/workspaces/demo/global-100", "POST", headers=auth)["id"]
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        ids = list(pool.map(lambda _: install(), range(2)))
    assert ids[0] == ids[1]
    demo = ids[0]
    scoped = dict(auth, **{"X-Workspace-Id":demo})
    def request(path, method="GET", body=None):
        return api(path, method, body, scoped)
    records = request("/api/records/company?limit=100")
    assert records["total"] == len(records["records"]) == 100
    assert {row["fields"]["rank"] for row in records["records"]} == set(range(1, 101))
    assert all(all(row["fields"].get(k) for k in ("domain","website","country","industry","source_url","city","registered_domain","website_checked_at","employee_count_exact","favicon_source_url","description")) for row in records["records"])
    assert all(row["fields"]["domain_check"]["dns"]["ns_records"] for row in records["records"])
    amazon = next(r for r in records["records"] if r["fields"]["rank"] == 1)
    assert amazon["fields"]["name"] == "Amazon"
    grant = request("/api/mcp/tokens", "POST", {"name": "Demo research QA", "capabilities": ["records:read"]})
    call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": "get_company", "arguments": {"company_id": amazon["id"]}}}
    reply = subprocess.run(["/opt/opengtm/engine.py", "mcp"], text=True,
                           input=grant["token"] + "\n" + json.dumps(call) + "\n",
                           capture_output=True, timeout=30, check=True)
    agent_record = json.loads(json.loads(reply.stdout)["result"]["content"][0]["text"])
    assert agent_record["id"] == amazon["id"] and agent_record["version"] == amazon["version"]
    for field in ("name", "domain", "research_source_url", "outreach_draft"):
        assert agent_record["fields"][field] == amazon["fields"][field]
    request("/api/mcp/tokens/" + grant["id"], "DELETE")
    walmart = next(r for r in records["records"] if r["fields"]["rank"] == 2)
    assert walmart["fields"]["domain"] == "walmart.com" and walmart["fields"]["website_host"] == "corporate.walmart.com"
    assert sum(bool(r["fields"].get("outreach_draft")) for r in records["records"]) == 5
    request("/api/records/company/"+amazon["id"], "PATCH", {"version":amazon["version"],"company":{"next_action":"Customer edit"}})
    assert install()==demo
    assert request("/api/records/company/"+amazon["id"])["fields"]["next_action"]=="Customer edit"
    seq = request("/api/outreach/sequences")["sequences"][0]
    url = "/api/outreach/sequences/" + seq["id"]
    assert seq["status"] == "draft" and len(seq["steps"]) == 2
    person = request("/api/records/person", "POST", {"company_id":amazon["id"],
        "person":{"full_name":"Demo Reviewer","email":recipient},"employment":{"title":"Test recipient"}})
    selection={"ids":[person["id"]],"sequence_id":seq["id"],"preview":True}
    assert request("/api/records/person/enroll","POST",{**selection,"verified_only":True})["skipped"][0]["reason"]=="verification_needed"
    assert request("/api/records/person/enroll","POST",selection)["eligible"]==1
    verified=request("/api/records/person/"+person["id"],"PATCH",{"version":person["version"],"person":{"email_verify_status":"valid"}})
    assert request("/api/records/person/enroll","POST",{**selection,"verified_only":True})["eligible"]==1
    changed=request("/api/records/person/"+person["id"],"PATCH",{"version":verified["version"],"person":{"email":"other@example.test"}})
    assert request("/api/records/person/enroll","POST",{**selection,"verified_only":True})["eligible"]==0
    request("/api/records/person/"+person["id"],"PATCH",{"version":changed["version"],"person":{"email":recipient,"email_verify_status":"valid"}})
    result = request("/api/records/person/enroll","POST",{"ids":[person["id"]],"sequence_id":seq["id"],"consent_source":"opt_in"})
    assert result["enrolled"] == 1
    assert request("/api/records/person/enroll","POST",selection)["skipped"][0]["reason"]=="already_enrolled"
    request("/api/outreach/smtp/config","PUT",{"smtp_host":"localhost","smtp_port":465,"smtp_use_tls":True,
        "smtp_email":"sender@example.test","smtp_password":secrets.token_hex(12),"outreach_footer":"Demo Lab, 100 Example Street"})
    request(url,"PUT",{"send_window_start":0,"send_window_end":0})
    request(url + "/start","POST")
    request(url + "/execute","POST")
    try:
        msg = inbox.get(timeout=35)
    except queue.Empty:
        print("Sends:", request(url+"/sends"),flush=True)
        raise RuntimeError("Worker did not deliver the message")
    assert msg["To"] == recipient and "Amazon" in msg["Subject"], msg["Subject"]
    body = msg.get_body(preferencelist=("plain",)).get_content()
    assert "Demo Reviewer" in body and "100 Example Street" in body, body.splitlines()[:4]
    for _ in range(40):
        sends = request(url+"/sends")["sends"]
        if len(sends) == 1 and sends[0]["status"] == "sent": break
        time.sleep(.25)
    else: raise AssertionError("Missing sent receipt")
    link = str(msg["List-Unsubscribe"]).strip("<>")
    summary=request("/api/records/company/"+amazon["id"]+"/outreach")
    assert summary["people"]==1 and summary["with_email"]==1 and any(a["event"]=="sent" for a in summary["activity"])
    assert link.startswith(origin+"/api/outreach/unsubscribe?")
    assert api(link[len(origin):], "POST")["status"] == "unsubscribed"
    assert any(x["email"] == recipient for x in request("/api/outreach/suppressions")["suppressions"])
    # Move only the disposable enrollment's clock forward. Require the worker to
    # have actually scheduled the second step three days after the first send.
    sequence_id = str(UUID(seq["id"]))
    due = subprocess.run(
        [engine.PG/"psql", "-qAt", "-v", "ON_ERROR_STOP=1", "-h", engine.ROOT/"socket",
         "-p", "43124", "-d", "postgres", "-c",
         f"""UPDATE outreach_enrollments SET next_send_at=now()
             WHERE sequence_id='{sequence_id}' AND current_step=1 AND sent_count=1
               AND next_send_at BETWEEN last_sent_at + interval '71 hours 59 minutes'
                                    AND last_sent_at + interval '72 hours 1 minute'
             RETURNING current_step"""],
        capture_output=True, text=True, check=True, **engine.identity("postgres"))
    assert due.stdout.strip() == "1", "The follow-up was not scheduled for 72 hours"
    request(url+"/execute","POST")
    for _ in range(80):
        sends = request(url+"/sends")["sends"]
        if any(s["status"] == "skipped" and s["skip_reason"] == "suppressed" for s in sends): break
        time.sleep(.25)
    else: raise AssertionError("Expected a suppressed follow-up receipt")
    assert inbox.empty(), "A follow-up reached an unsubscribed recipient"
    request(url+"/pause","POST")
    request("/api/workspaces/"+demo,"DELETE")
    assert demo not in {w["id"] for w in api("/api/workspaces", headers=auth)["workspaces"]}
    assert api("/api/records/company",headers=dict(auth, **{"X-Workspace-Id":main}))["total"] == 0
    assert install() != demo
    print("PASS: concurrent installation, 100 sourced records, scoped MCP company research, enrollment, authenticated TLS SMTP delivery, "
          "personalization, sent receipt, unsubscribe, suppressed 72-hour follow-up, removal, workspace isolation and reinstall.")


if __name__ == "__main__":
    if engine.ROOT.exists() or any(p.name != "lo" for p in Path("/sys/class/net").iterdir()):
        sys.exit("Use a disposable empty runtime with --network none.")
    with tempfile.TemporaryDirectory() as tmp, socketserver.ThreadingTCPServer(("127.0.0.1",465),Mailbox) as smtp:
        cert = Path(tmp)/"cert.pem"
        key = Path(tmp)/"key.pem"
        subprocess.run(["openssl","req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost",
            "-addext","subjectAltName=DNS:localhost","-keyout",key,"-out",cert],check=True,stderr=subprocess.DEVNULL)
        os.chmod(tmp,0o755)
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert,key)
        smtp.socket = tls.wrap_socket(smtp.socket,server_side=True)
        threading.Thread(target=smtp.serve_forever,daemon=True).start()
        test_config = {"APP_ENV":"test","SSL_CERT_FILE":str(cert),"OUTREACH_PUBLIC_BASE_URL":origin,"EGRESS_ALLOW_HOSTS":"localhost:465",
                       "AUTOMATIONS_ENABLED":"true"}
        entry = "import sys;sys.path.insert(0,'/opt/opengtm');import engine;base=engine.environment;engine.environment=lambda k:dict(base(k),**"+repr(test_config)+");sys.argv=sys.argv[1:];engine.main()"
        child = subprocess.Popen([sys.executable,"-c",entry,engine.__file__,"serve"], stdout=subprocess.DEVNULL)
        try:
            for _ in range(300):
                if (engine.ROOT/"ready").exists(): break
                if child.poll() is not None: raise RuntimeError("Engine failed to start")
                time.sleep(.25)
            exercise()
        finally:
            child.terminate()
            child.wait(timeout=90)
            smtp.shutdown()
