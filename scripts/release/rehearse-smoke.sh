#!/usr/bin/env bash
# Fixture smoke tests (release gate for issue #120): on a fresh rehearsal stack built from the shipping
# Dockerfiles, exercise authentication, REST, CSV-shaped import, a workbook enrichment run, the SSE event stream,
# audiences, destinations, outreach and the MCP server (stdio and SSE). Nothing leaves the Compose network: the
# only "provider" is the repository's deterministic provider simulator (apps/backend-go/cmd/providersim, Compose
# profile `bench`). An email waterfall column reaches it through a fixture connector manifest
# (scripts/release/fixtures/providersim_email.yaml), and the webhook destination delivers to it.
#
#   scripts/release/rehearse-smoke.sh
#
# The stack runs with APP_ENV=bench, which is not a development value: the production startup checks apply
# (https OUTREACH_PUBLIC_BASE_URL, real secrets), and EGRESS_ALLOW_HOSTS=providersim lets provider manifests and
# webhook deliveries reach the simulator's private address (the http column never honours an allow-list, so it is
# not used here). After first-run setup a failing check does not stop the run, so one run reports every failure;
# the result is FAIL if any check failed.
#
# Not covered here, by design: real provider, SMTP, CRM and LLM traffic (see "Live-provider validation" in
# docs/operations/release-rehearsals.md). Environment: see rehearse-install.sh.
set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/rehearsal-lib.sh"

rh_init "Fixture smoke tests"
START=$SECONDS
SIM="http://providersim:8099"
RH_WS="" OTHER_WS="" WB="" LEAD1=0 LEAD2=0 AUD="" DEST="" SEQ="" MCP_TOKEN="" SSE_TICKET="" SSE_PID=""
RH_EXTRA_OVERRIDE="$RH_ROOT/scripts/release/rehearsal.smoke.compose.yml"
# The connector directory the API and the worker read: the built-in manifests plus the fixture connector that
# calls the simulator. World-readable, because the containers run as the distroless non-root user.
MANIFESTS="$RH_WORK/manifests"
cp -r "$RH_ROOT/apps/backend-go/internal/manifest/builtin/manifests" "$MANIFESTS"
cp "$RH_ROOT/scripts/release/fixtures/providersim_email.yaml" "$MANIFESTS/providersim_email.yaml"
chmod -R a+rX "$MANIFESTS"
cat >>"$RH_ENV" <<EOF
OUTREACH_PUBLIC_BASE_URL=https://outreach.rehearsal.invalid
CORS_ORIGINS=$RH_BASE
REHEARSAL_MANIFESTS_DIR=$MANIFESTS
EOF
sed -i 's/^APP_ENV=.*/APP_ENV=bench/' "$RH_ENV"

j() { python3 -I -c 'import json,sys; print(json.dumps(json.loads(sys.argv[1])))' "$1"; }

build_fixture_images() {
  local need=0 i
  for i in opengtm-rehearsal-mcp-go:local opengtm-rehearsal-providersim:local; do
    docker image inspect "$i" >/dev/null 2>&1 || need=1
  done
  if [[ "${REHEARSAL_NO_BUILD:-}" == "1" && "$need" == "0" ]]; then echo "reusing existing mcp and providersim images"; return 0; fi
  dc --profile mcp --profile bench build mcp providersim 2>&1 | tail -n 5
  return "${PIPESTATUS[0]}"
}

up_with_simulator() { dc --profile bench up -d 2>&1 | tail -n 20; return "${PIPESTATUS[0]}"; }

# sim_stats: the simulator's call counters, read from inside the Compose network (it has no host port).
sim_calls() { dc exec -T nginx wget -qO- "$SIM/stats" | rh_json "d['calls']"; }

# --- authentication ---------------------------------------------------------------------------------------

auth_refusals() {
  local code
  code="$(rh_http_code "$RH_BASE/api/workbooks/")"
  [[ "$code" == "401" ]] || { echo "GET /api/workbooks/ without a token -> $code, wanted 401"; return 1; }
  code="$(rh_http_code -H 'Authorization: Bearer not-a-token' "$RH_BASE/api/workbooks/")"
  [[ "$code" == "401" ]] || { echo "GET /api/workbooks/ with a forged token -> $code, wanted 401"; return 1; }
  code="$(rh_http_code --data-urlencode "username=$RH_USER" --data-urlencode 'password=wrong-password-000' "$RH_BASE/auth/token")"
  [[ "$code" == "401" ]] || { echo "POST /auth/token with a wrong password -> $code, wanted 401"; return 1; }
  code="$(rh_http_code -H 'Content-Type: application/json' -d '{"username":"second-admin","password":"another-long-password-1","setup_token":"x"}' "$RH_BASE/auth/setup")"
  [[ "$code" == "409" || "$code" == "403" ]] || { echo "POST /auth/setup after setup -> $code, wanted 409"; return 1; }
  echo "no token 401, forged token 401, wrong password 401, second /auth/setup $code"
}

workspace_context() {
  rh_req GET /api/workspaces >/dev/null; rh_want 200 "GET /api/workspaces" || return 1
  RH_WS="$(rh_out "[w['id'] for w in d['workspaces'] if w.get('slug')=='main'][0]")" || { echo "no main workspace: $(head -c 300 "$RH_WORK/req.out")"; return 1; }
  rh_req POST /api/workspaces '{"name":"Smoke Other","description":"second tenant","icon":"S"}' >/dev/null; rh_want "200 201" "POST /api/workspaces" || return 1
  OTHER_WS="$(rh_out "d['id']")"
  [[ -n "$RH_WS" && -n "$OTHER_WS" && "$RH_WS" != "$OTHER_WS" ]] || { echo "workspace ids: main='$RH_WS' other='$OTHER_WS'"; return 1; }
  echo "main workspace $RH_WS; second workspace $OTHER_WS"
}

# --- REST, import and enrichment ----------------------------------------------------------------------------

create_workbook() {
  local body
  body="$(j '{"name":"Smoke workbook","columns_config":[
    {"id":"company","name":"Company","type":"lead_field","lead_field":"company"},
    {"id":"website","name":"Website","type":"lead_field","lead_field":"website"},
    {"id":"email","name":"Email","type":"lead_field","lead_field":"email"},
    {"id":"calc_len","name":"Name length","type":"formula","formula":"len({company})"},
    {"id":"sim_email","name":"Simulated email","type":"waterfall","waterfall":["providersim_email"],"target_field":"email"}]}')" || return 1
  rh_req POST /api/workbooks/ "$body" >/dev/null; rh_want "200 201" "POST /api/workbooks/" || return 1
  WB="$(rh_out "d['id']")"
  [[ -n "$WB" ]] || { echo "no workbook id"; return 1; }
  echo "workbook $WB created with a formula column and an email waterfall whose only provider is the simulator connector"
}

import_rows() {
  # Three different registrable domains: the import de-duplicates rows by domain.
  local body='{"rows":[{"Company":"Globex","Website":"https://globex.test"},{"Company":"Initech","Website":"https://initech.test"},{"Company":"Umbrella Corp","Website":"https://umbrella-corp.test"}]}'
  rh_req POST "/api/workbooks/$WB/import/preview" "$body" >/dev/null; rh_want 200 "POST import/preview" || return 1
  echo "preview: $(head -c 300 "$RH_WORK/req.out")"
  rh_req POST "/api/workbooks/$WB/import" "$body" >/dev/null; rh_want 200 "POST import" || return 1
  echo "import: $(head -c 300 "$RH_WORK/req.out")"
  rh_req GET "/api/workbooks/$WB" >/dev/null; rh_want 200 "GET workbook" || return 1
  [[ "$(rh_out "'%d|%d' % (len(d['rows']), d['total_rows'])")" == "3|3" ]] || { echo "expected 3 imported rows: $(head -c 400 "$RH_WORK/req.out")"; return 1; }
  rh_out "sorted((r.get('data') or r).get('company') or '' for r in d['rows'])" | grep -q "Globex" \
    || { echo "imported rows do not carry the mapped company: $(head -c 600 "$RH_WORK/req.out")"; return 1; }
  echo "3 CSV-shaped rows imported with the header mapping (Company -> company) and read back"
}

import_records() {
  local body
  body="$(python3 -I -c 'import json; print(json.dumps({"record_type":"company","source":"csv:smoke","idempotency_key":"smoke-1","csv":"Company Name,Company Domain\nGlobex,globex.example.com\nInitech,initech.example.com\n"}))')"
  rh_req POST /api/record-imports/preview "$body" >/dev/null; rh_want 200 "POST /api/record-imports/preview" || return 1
  rh_req POST /api/record-imports "$body" >/dev/null; rh_want "200 201" "POST /api/record-imports" || return 1
  [[ "$(rh_out "'%s|%s' % (d['imported'], d['rejected'])")" == "2|0" ]] || { echo "record import: $(head -c 400 "$RH_WORK/req.out")"; return 1; }
  rh_req POST /api/record-imports "$body" >/dev/null; rh_want "200 201" "POST /api/record-imports (replay)" || return 1
  [[ "$(rh_out "d['replayed']")" == "True" ]] || { echo "the same idempotency key was not replayed: $(head -c 300 "$RH_WORK/req.out")"; return 1; }
  rh_req GET /api/records/company >/dev/null; rh_want 200 "GET /api/records/company" || return 1
  grep -q "Globex" "$RH_WORK/req.out" || { echo "imported company not listed: $(head -c 400 "$RH_WORK/req.out")"; return 1; }
  echo "CSV import into Companies: 2 imported, 0 rejected, replay is idempotent, GET /api/records/company lists them"
}

# The SSE stream is opened before the run and read for 20 s (the heartbeat interval is 15 s), through nginx.
sse_open() {
  rh_req POST /api/events/ticket '{}' >/dev/null; rh_want 200 "POST /api/events/ticket" || return 1
  SSE_TICKET="$(rh_out "d['ticket']")"
  (curl -s -N --max-time 20 -D "$RH_WORK/sse.headers" -o "$RH_WORK/sse.body" "$RH_BASE/api/events?ticket=$SSE_TICKET" >/dev/null 2>&1; true) &
  SSE_PID=$!
  local code; code="$(rh_http_code "$RH_BASE/api/events")"
  [[ "$code" == "401" || "$code" == "403" ]] || { echo "GET /api/events without a ticket -> $code, wanted 401"; return 1; }
  echo "ticket minted; stream opened in the background; a request without a ticket -> $code"
}

run_enrichment() {
  local before sim_before
  before="$(rh_max_job)"; sim_before="$(sim_calls)" || { echo "the provider simulator is not reachable from the Compose network"; return 1; }
  rh_req GET "/api/workbooks/$WB/run/estimate" >/dev/null; rh_want 200 "GET run/estimate" || return 1
  rh_req POST "/api/workbooks/$WB/run" '{}' >/dev/null; rh_want "200 202" "POST run" || return 1
  echo "run: $(head -c 200 "$RH_WORK/req.out")"
  rh_drain "$before" 120 || return 1
  [[ "$(rh_psql "SELECT count(*) FROM jobs WHERE id > $before AND type = 'run_workbook' AND executor = 'go' AND status = 'completed'")" -ge 1 ]] \
    || { echo "no completed run_workbook job on the go executor"; return 1; }
  rh_req GET "/api/workbooks/$WB" >/dev/null; rh_want 200 "GET workbook" || return 1
  python3 -I - "$RH_WORK/req.out" <<'PY' || return 1
import json, sys
d = json.load(open(sys.argv[1]))
want = {"Globex": ("6", "smoke.fixture@globex.test"), "Initech": ("7", "smoke.fixture@initech.test"),
        "Umbrella Corp": ("13", "smoke.fixture@umbrella-corp.test")}
bad = []
for r in d["rows"]:
    data = r.get("data") or r
    enr = r.get("enrichments") or {}
    name = data.get("company")
    def val(col):
        c = enr.get(col)
        if isinstance(c, dict):
            return str(c.get("value")), c.get("status")
        return str(data.get(col)), None
    ln, ln_status = val("calc_len")
    em, em_status = val("sim_email")
    if name not in want or (ln, em) != want[name]:
        bad.append((name, ln, ln_status, em, em_status))
if bad or len(d["rows"]) != 3:
    print("unexpected cell values (company, formula, status, http, status):", bad)
    print(json.dumps(d["rows"])[:1200])
    sys.exit(1)
print("formula and provider cells of all 3 rows hold the expected values (persisted, read back through the API)")
PY
  local sim_after; sim_after="$(sim_calls)"
  ((sim_after - sim_before >= 3)) || { echo "the simulator saw $((sim_after - sim_before)) calls, expected at least 3"; return 1; }
  echo "provider simulator calls during the run: $((sim_after - sim_before))"
}

sse_result() {
  [[ -n "$SSE_PID" ]] || { echo "the stream was never opened"; return 1; }
  wait "$SSE_PID" 2>/dev/null
  grep -qi '^HTTP/[0-9.]* 200' "$RH_WORK/sse.headers" || { echo "GET /api/events did not answer 200: $(head -n 3 "$RH_WORK/sse.headers")"; return 1; }
  grep -qi '^content-type: text/event-stream' "$RH_WORK/sse.headers" || { echo "not an event stream: $(cat "$RH_WORK/sse.headers")"; return 1; }
  [[ -s "$RH_WORK/sse.body" ]] || { echo "the stream delivered no frame in 20 s (nginx buffering?)"; return 1; }
  local code; code="$(rh_http_code --max-time 5 "$RH_BASE/api/events?ticket=$SSE_TICKET")"
  [[ "$code" == "401" || "$code" == "403" ]] || { echo "a used ticket was accepted again (HTTP $code)"; return 1; }
  echo "text/event-stream through nginx, $(wc -c <"$RH_WORK/sse.body") bytes in 20 s ($(grep -c '' "$RH_WORK/sse.body") lines); the ticket is single-use ($code)"
}

# --- tenant isolation ---------------------------------------------------------------------------------------

tenant_isolation() {
  local main="$RH_WS"
  RH_WS="$OTHER_WS"
  rh_req GET "/api/workbooks/$WB" >/dev/null
  local code="$RH_CODE"
  rh_req GET /api/workbooks/ >/dev/null
  local leaked=0; grep -q "$WB" "$RH_WORK/req.out" && leaked=1
  rh_req GET /api/records/company >/dev/null
  grep -q "Globex" "$RH_WORK/req.out" && leaked=1
  RH_WS="$main"
  [[ "$code" == "404" || "$code" == "403" ]] || { echo "the main workspace's workbook answered $code in the second workspace"; return 1; }
  ((leaked == 0)) || { echo "main-workspace data is visible in the second workspace"; return 1; }
  echo "the workbook is $code in the second workspace and neither it nor the imported companies are listed there"
}

# --- audiences and destinations -------------------------------------------------------------------------------

create_leads() {
  rh_req POST /api/lead '{"company":"Globex","website":"https://globex.example.com","email":"hello@globex.example.com"}' >/dev/null; rh_want 200 "POST /api/lead" || return 1
  LEAD1="$(rh_out "d['id']")"
  rh_req POST /api/lead '{"company":"Initech","website":"https://initech.example.com","email":"hello@initech.example.com"}' >/dev/null; rh_want 200 "POST /api/lead" || return 1
  LEAD2="$(rh_out "d['id']")"
  rh_req GET /api/leads >/dev/null; rh_want 200 "GET /api/leads" || return 1
  grep -q "Initech" "$RH_WORK/req.out" || { echo "created lead not listed: $(head -c 300 "$RH_WORK/req.out")"; return 1; }
  echo "leads $LEAD1 and $LEAD2 created and listed"
}

audience_and_destination() {
  local before sim_before
  rh_req POST /api/audiences '{"name":"Smoke everyone"}' >/dev/null; rh_want "200 201" "POST /api/audiences" || return 1
  AUD="$(rh_out "d['id']")"
  rh_req POST /api/audience-destinations "$(j '{"audience_id":"'"$AUD"'","destination_type":"webhook","name":"Smoke sink","config":{"url":"'"$SIM"'/email-finder"}}')" >/dev/null
  rh_want "200 201" "POST /api/audience-destinations" || return 1
  DEST="$(rh_out "d['id']")"
  before="$(rh_max_job)"; sim_before="$(sim_calls)"
  rh_req POST "/api/audiences/$AUD/refresh" '{}' >/dev/null; rh_want "200 202" "POST audience refresh" || return 1
  rh_drain "$before" 120 || return 1
  rh_req GET "/api/audiences/$AUD/members" >/dev/null; rh_want 200 "GET audience members" || return 1
  local members; members="$(rh_out "len(d if isinstance(d, list) else d.get('members', d.get('items', [])))")"
  [[ "$members" -ge 2 ]] || { echo "audience has $members members, expected at least 2: $(head -c 400 "$RH_WORK/req.out")"; return 1; }
  # The refresh emits the membership; a destination sync delivers it (start one if the refresh did not).
  if [[ "$(rh_psql "SELECT count(*) FROM jobs WHERE id > $before AND type = 'audience_destination_sync'")" == "0" ]]; then
    rh_req POST "/api/audience-destinations/$DEST/sync" '{}' >/dev/null; rh_want "200 202" "POST destination sync" || return 1
    rh_drain "$before" 120 || return 1
  fi
  rh_req GET "/api/audience-destinations/$DEST/runs" >/dev/null; rh_want 200 "GET destination runs" || return 1
  python3 -I - "$RH_WORK/req.out" <<'PY' || return 1
import json, sys
d = json.load(open(sys.argv[1]))
runs = d.get("runs", d.get("items", d if isinstance(d, list) else []))
ok = [r for r in runs if r.get("succeeded", 0) >= 2 and r.get("failed", 0) == 0]
if not ok:
    print("no destination run delivered both members:", json.dumps(d)[:800]); sys.exit(1)
print("destination run %s: status %s, attempted %s, succeeded %s, failed %s" % (ok[0]["id"], ok[0]["status"], ok[0]["attempted"], ok[0]["succeeded"], ok[0]["failed"]))
PY
  local sim_after; sim_after="$(sim_calls)"
  ((sim_after - sim_before >= 1)) || { echo "the webhook sink saw no delivery"; return 1; }
  echo "audience $AUD has $members members; the webhook destination delivered to the simulator ($((sim_after - sim_before)) requests)"
}

# --- outreach ---------------------------------------------------------------------------------------------------

outreach() {
  rh_req GET /api/outreach/smtp/status >/dev/null; rh_want 200 "GET /api/outreach/smtp/status" || return 1
  [[ "$(rh_out "d['configured']")" == "False" ]] || { echo "SMTP reports configured on a fresh install"; return 1; }
  rh_req POST /api/outreach/sequences '{"name":"Smoke sequence","consent_basis":"interest","steps":[{"step_number":1,"subject":"Hi","body_html":"<p>hello</p>","delay_hours":0}]}' >/dev/null
  rh_want "200 201" "POST /api/outreach/sequences" || return 1
  SEQ="$(rh_out "d['id']")"
  rh_req POST /api/outreach/suppressions '{"email":"hello@initech.example.com","reason":"smoke"}' >/dev/null; rh_want "200 201" "POST /api/outreach/suppressions" || return 1
  rh_req POST "/api/outreach/sequences/$SEQ/enroll" "{\"lead_ids\":[$LEAD1,$LEAD2]}" >/dev/null; rh_want 200 "POST enroll" || return 1
  local enrolled; enrolled="$(rh_out "d['enrolled']")"
  echo "enroll: $(head -c 300 "$RH_WORK/req.out")"
  [[ "$enrolled" == "1" ]] || { echo "expected exactly 1 enrolment (the other lead's address is suppressed), got $enrolled"; return 1; }
  rh_req GET "/api/outreach/sequences/$SEQ" >/dev/null; rh_want 200 "GET sequence" || return 1
  grep -q "Smoke sequence" "$RH_WORK/req.out" || { echo "sequence does not read back"; return 1; }
  rh_req GET /api/outreach/suppressions >/dev/null; rh_want 200 "GET suppressions" || return 1
  grep -q "hello@initech.example.com" "$RH_WORK/req.out" || { echo "suppression not listed"; return 1; }
  local code; code="$(rh_http_code "$RH_BASE/api/outreach/unsubscribe?token=forged")"
  [[ "$code" =~ ^4 ]] || { echo "GET /api/outreach/unsubscribe with a forged token -> $code, wanted a 4xx"; return 1; }
  [[ "$(rh_psql "SELECT count(*) FROM jobs WHERE type = 'send'")" == "0" ]] || { echo "a send job was queued without starting the sequence"; return 1; }
  echo "sequence created, 1 of 2 leads enrolled (the suppressed address is skipped), forged unsubscribe token -> $code, nothing sent"
}

# --- MCP --------------------------------------------------------------------------------------------------------

mcp_token() {
  rh_req POST /api/mcp/tokens '{"name":"smoke","capabilities":["leads:read"]}' >/dev/null; rh_want "200 201" "POST /api/mcp/tokens" || return 1
  MCP_TOKEN="$(rh_out "d['token']")"
  [[ -n "$MCP_TOKEN" ]] || { echo "no token in the response"; return 1; }
  echo "read-only workspace token created (prefix $(rh_out "d.get('prefix','')"))"
}

mcp_frames() { # Content-Length framed JSON-RPC requests for the stdio transport
  python3 -I -c '
import json, sys
msgs = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
        {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "find_leads", "arguments": {"query": "Globex"}}},
        {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "create_lead", "arguments": {"company": "Must Not Exist"}}}]
out = b""
for m in msgs:
    b = json.dumps(m).encode()
    out += b"Content-Length: %d\r\n\r\n" % len(b) + b
sys.stdout.buffer.write(out)'
}

mcp_stdio() {
  mcp_frames >"$RH_WORK/mcp.in"
  # The command of the README ("Connect an AI agent"), with the rehearsal's project and files.
  dc --profile mcp run --rm -T --no-deps -e "OPENGTM_MCP_TOKEN=$MCP_TOKEN" mcp stdio <"$RH_WORK/mcp.in" >"$RH_WORK/mcp.out" 2>"$RH_WORK/mcp.err" \
    || { echo "opengtm-mcp stdio exited non-zero:"; tail -n 15 "$RH_WORK/mcp.err"; return 1; }
  python3 -I - "$RH_WORK/mcp.out" <<'PY' || { tail -n 10 "$RH_WORK/mcp.err"; return 1; }
import json, re, sys
raw = open(sys.argv[1], "rb").read()
msgs, pos = {}, 0
while True:
    m = re.compile(rb"Content-Length: (\d+)\r\n\r\n").search(raw, pos)
    if not m:
        break
    body = raw[m.end():m.end() + int(m.group(1))]
    pos = m.end() + int(m.group(1))
    d = json.loads(body)
    msgs[d.get("id")] = d
def fail(msg):
    print(msg, raw[:600]); sys.exit(1)
if set(msgs) != {1, 2, 3, 4}:
    fail("expected responses 1..4, got %s:" % sorted(msgs, key=str))
info = msgs[1]["result"]["serverInfo"]
tools = [t["name"] for t in msgs[2]["result"]["tools"]]
if "find_leads" not in tools:
    fail("tools/list has no find_leads:")
found = json.dumps(msgs[3])
if "Globex" not in found or "error" in msgs[3]:
    fail("find_leads did not return the lead created through REST:")
denied = json.dumps(msgs[4])
if "Must Not Exist" in denied and "error" not in denied.lower() and "denied" not in denied.lower() and "not" not in denied.lower():
    fail("a read-only token created a lead:")
print("initialize -> %s %s; tools/list -> %d tools; find_leads returned the REST-created lead; create_lead with a read-only token: %s"
      % (info["name"], info["version"], len(tools), denied[:160]))
PY
  [[ "$(rh_psql "SELECT count(*) FROM leads WHERE company = 'Must Not Exist'")" == "0" ]] || { echo "the read-only token wrote a lead"; return 1; }
  if dc --profile mcp run --rm -T --no-deps -e "OPENGTM_MCP_TOKEN=ycp_forged_token_000000000000" mcp stdio <"$RH_WORK/mcp.in" >"$RH_WORK/mcp.bad" 2>&1 \
     && grep -q "Globex" "$RH_WORK/mcp.bad"; then
    echo "a forged token was served data"; return 1
  fi
  echo "a forged token gets no data"
}

mcp_sse() {
  dc --profile mcp up -d mcp >"$RH_WORK/mcp-up.out" 2>&1 || { echo "docker compose --profile mcp up -d mcp failed:"; tail -n 10 "$RH_WORK/mcp-up.out"; return 1; }
  local req='{"jsonrpc":"2.0","id":7,"method":"tools/list"}' out
  rh_wait 30 "mcp SSE endpoint" dc exec -T nginx wget -qO- http://mcp:3100/sse || {
    echo "the mcp service does not answer GET /sse on the Compose network:"; dc ps -a mcp 2>&1 | tail -n 3; dc logs --no-color --tail 15 mcp 2>&1; return 1; }
  out="$(dc exec -T nginx wget -qO- --header "Authorization: Bearer $MCP_TOKEN" --header 'Content-Type: application/json' --post-data "$req" http://mcp:3100/message 2>&1)" \
    || { echo "POST /message failed: $out"; dc logs --no-color --tail 15 mcp 2>&1; return 1; }
  grep -q '"find_leads"' <<<"$out" || { echo "POST /message tools/list has no find_leads: $(head -c 300 <<<"$out")"; return 1; }
  if dc exec -T nginx wget -qO- --header 'Content-Type: application/json' --post-data "$req" http://mcp:3100/message >/dev/null 2>&1; then
    echo "POST /message without a token was accepted"; return 1
  fi
  echo "compose mcp profile: GET /sse answers, POST /message tools/list works with the token and is refused without one"
}

# The internal browser service: its authenticated health endpoint reports the browser state; no token, no answer.
# Asked from inside its own container (it publishes no port and browser_net has no route in from the host).
browser_service() {
  local tok out
  tok="$(grep '^BROWSER_SERVICE_TOKEN=' "$RH_ENV" | cut -d= -f2)"
  out="$(dc exec -T browser python -c '
import sys, urllib.error, urllib.request
url = "http://127.0.0.1:8090/v1/health"
print(urllib.request.urlopen(urllib.request.Request(url, headers={"Authorization": "Bearer " + sys.argv[1]}), timeout=15).read().decode())
try:
    urllib.request.urlopen(url, timeout=15)
    print("NOAUTH 200")
except urllib.error.HTTPError as e:
    print("NOAUTH", e.code)
' "$tok" 2>&1)" || { echo "GET /v1/health inside the browser container failed: $(tail -n 5 <<<"$out")"; return 1; }
  grep -q '^NOAUTH 401$' <<<"$out" || { echo "GET /v1/health without the token was not refused with 401: $out"; return 1; }
  head -n 1 <<<"$out" | grep -q '"ready"' || { echo "the browser is not reported ready: $(head -n 1 <<<"$out" | cut -c1-300)"; return 1; }
  echo "GET /v1/health with the service token: $(head -n 1 <<<"$out" | cut -c1-260); without it: 401"
}

final_state() {
  local bad
  bad="$(dc ps -a --format '{{.Service}}|{{.State}}|{{.Health}}' | awk -F'|' '$1!="migrate" && ($2!="running" || $3=="unhealthy")')"
  [[ -z "$bad" ]] || { echo "services not running at the end:"; echo "$bad"; return 1; }
  [[ "$(rh_psql "SELECT count(*) FROM jobs WHERE status = 'failed'")" == "0" ]] || { echo "failed jobs:"; rh_psql "SELECT id, type, left(error, 200) FROM jobs WHERE status = 'failed'"; return 1; }
  local errs; errs="$(dc logs --no-color api-go worker-go scheduler-go 2>&1 | grep -c '"level":"ERROR"\|level=ERROR' || true)"
  echo "all services still running; no failed job; ERROR lines in the api/worker/scheduler logs: $errs"
  if [[ "$errs" != "0" ]]; then dc logs --no-color api-go worker-go scheduler-go 2>&1 | grep '"level":"ERROR"\|level=ERROR' | tail -n 10; fi
}

rh_step "Dockerfile Go version matches go.mod's toolchain"       rh_toolchain_pin
rh_step "build or reuse the stack images"                         rh_build
rh_step "build or reuse the mcp and provider simulator images"    build_fixture_images
rh_step "start the default stack plus the provider simulator"     up_with_simulator
rh_step "stack becomes healthy under APP_ENV=bench"               rh_wait_healthy
rh_step "auth: first-run setup through the API"                   rh_first_run_setup
rh_step "auth: log in and read /auth/me"                          rh_login
RH_SOFT=1
rh_step "auth: missing, forged and wrong credentials are refused" auth_refusals
rh_step "REST: workspaces, and a second workspace"                workspace_context
rh_step "REST: create a workbook"                                 create_workbook
rh_step "import: CSV-shaped rows into the workbook"               import_rows
rh_step "import: CSV into Companies (idempotent)"                 import_records
rh_step "SSE: mint a ticket and open /api/events"                 sse_open
rh_step "enrichment: run the workbook on the Go worker"           run_enrichment
rh_step "SSE: the stream delivered frames through nginx"          sse_result
rh_step "tenant isolation between the two workspaces"             tenant_isolation
rh_step "REST: create leads"                                      create_leads
rh_step "audience refresh and webhook destination delivery"       audience_and_destination
rh_step "outreach: sequence, suppression, enrolment"              outreach
rh_step "MCP: create a read-only workspace token"                 mcp_token
rh_step "MCP: stdio transport (README command)"                   mcp_stdio
rh_step "MCP: SSE transport (compose mcp profile)"                mcp_sse
rh_step "browser service: authenticated health, browser ready"    browser_service
rh_step "final state: services up, no failed job"                 final_state
rh_info "elapsed $((SECONDS - START))s"
rh_finish
