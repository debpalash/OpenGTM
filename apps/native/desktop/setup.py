"""Submit first-run setup entirely inside the managed engine."""
import http.client
import json
import subprocess
import sys

account = json.load(sys.stdin)
account["setup_token"] = subprocess.check_output(
    ["/opt/opengtm/engine.py", "setup-token"], text=True, timeout=10
).strip()
api = http.client.HTTPConnection("127.0.0.1", 43123, timeout=20)
try:
    api.request("POST", "/auth/setup", json.dumps(account), {"Content-Type": "application/json"})
    response = api.getresponse()
    print(json.dumps({"status": response.status, "body": json.load(response)}))
finally:
    api.close()
