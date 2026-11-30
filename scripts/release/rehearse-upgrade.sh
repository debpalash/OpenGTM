#!/usr/bin/env bash
# Upgrade rehearsal (release gate for issue #120): a REAL v3.0.0 (Python) installation is built from the v3.0.0
# tag's own code and migrations, seeded through its own API, and then upgraded to the Go runtime the supported way:
#
#   1. v3.0.0's Alembic builds the database (head 3f4051627384); v3's API creates an admin, a non-admin member, two
#      more workspaces, a saved provider key, an encrypted workspace secret, leads, a workbook function and two
#      workbooks with a QUEUED run each; a chat conversation, an LLM usage row and a signal are written with v3's own
#      code (scripts/release/v3-seed.py), plus its SQLite data directory. One queued run is then left the way a
#      killed v3 worker leaves it (processing, no tenant column), and a job with no derivable tenant is added.
#   2. The Go API and worker REFUSE to start on that database (startup schema check).
#   3. `docker compose run --rm migrate`           bridges 3f4051627384 -> baseline (internal/migrate) and adopts it:
#      the interrupted job is back in the queue with its tenant, the underivable one is failed with a reason.
#   4. `... migrate import-v3 --dry-run`, then for real: copies workspaces/settings/chat/functions from the SQLite
#      files. No row v3 kept in PostgreSQL is lost (per-table counts).
#   5. The API starts WITHOUT a worker; the SAME admin logs in with the v3 password (same SECRET_KEY) and cancels one
#      queued v3 run. Then the whole stack starts: the Go worker finishes the other queued v3 run and its results are
#      read back; the cancelled one never runs.
#   6. Every seeded item is read back through the Go API, the v3 usage accounting included; a member of one
#      workspace cannot read another, through the API and as the runtime database role (row-level security).
#
#   scripts/release/rehearse-upgrade.sh [--python-ref REF]
#
# --python-ref other than v3.0.0 builds that ref instead (it must have Alembic and apps/api/main.py); the checks
# below are written for v3.0.0's data model. Details: docs/operations/release-rehearsals.md.
#
# Environment: see rehearse-install.sh; plus REHEARSAL_UV_IMAGE (default ghcr.io/astral-sh/uv:python3.12-bookworm-slim)
# for the container that runs the legacy Alembic and app.
set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/rehearsal-lib.sh"

PY_REF="v3.0.0"
while (($#)); do
  case "$1" in
    --python-ref) PY_REF="${2:?--python-ref needs a git ref}"; shift 2 ;;
    -h|--help) sed -n '2,27p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
UV_IMAGE="${REHEARSAL_UV_IMAGE:-ghcr.io/astral-sh/uv:python3.12-bookworm-slim}"

rh_init "Upgrade rehearsal from $PY_REF"
START=$SECONDS
RH_USER="admin"
MEMBER_PASSWORD="member-$(rh_rand 8)-Pw"
V3_PROVIDER_KEY="sk-ant-rehearsal-$(rh_rand 12)"
V3_WS_SECRET="hubspot-rehearsal-$(rh_rand 10)"
V3_APP_PASSWORD="$(rh_rand 16)"
SEEDJSON="$RH_WORK/v3data/seed.json"
ORPHAN_JOB=0

# One v3 container run: the ref's tree copied in (the mount stays read-only), its locked deps, the data dir.
# $1 is the database login: "owner" for Alembic (DDL), "app" for the application. The application must NOT run as the
# superuser: v3.0.0 then refuses its Postgres lead store and silently keeps leads in per-workspace SQLite files, which
# is not how a real deployment (a non-super role under row-level security) behaves. Runs as the host user so the work
# dir can be removed afterwards.
v3_run() { # v3_run owner|app <shell command run in /tmp/work>
  local who="$1" cmd="$2" pw dbuser dbpass
  pw="$(grep '^POSTGRES_PASSWORD=' "$RH_ENV" | cut -d= -f2)"
  if [[ "$who" == "app" ]]; then dbuser="v3_app"; dbpass="$V3_APP_PASSWORD"; else dbuser="yupcha"; dbpass="$pw"; fi
  docker run --rm --user "$(id -u):$(id -g)" --network "${RH_PROJECT}_lead_net" -v "$RH_WORK/legacy:/src:ro" -v "$RH_WORK/v3data:/data" \
    -v "$RH_ROOT/scripts/release/v3-seed.py:/seed.py:ro" \
    -e "DATABASE_URL=postgresql+psycopg://$dbuser:$dbpass@postgres:5432/yupcha" \
    -e "SECRET_KEY=$(grep '^SECRET_KEY=' "$RH_ENV" | cut -d= -f2)" -e APP_ENV=local \
    -e "V3_ADMIN_PASSWORD=$RH_PASSWORD" -e "V3_MEMBER_PASSWORD=$MEMBER_PASSWORD" \
    -e "V3_PROVIDER_KEY=$V3_PROVIDER_KEY" -e "V3_WS_SECRET=$V3_WS_SECRET" \
    -e HOME=/tmp -e UV_CACHE_DIR=/tmp/uvcache -e UV_LINK_MODE=copy -e PYTHONPATH=/tmp/work "$UV_IMAGE" \
    sh -c "cp -r /src /tmp/work && cd /tmp/work && rm -rf data && ln -s /data data && uv sync --frozen --no-dev -q && $cmd"
}

legacy_database() {
  git -C "$RH_ROOT" rev-parse --verify --quiet "$PY_REF^{commit}" >/dev/null || { echo "git ref $PY_REF does not exist in this clone"; return 1; }
  mkdir -p "$RH_WORK/legacy" "$RH_WORK/v3data"
  git -C "$RH_ROOT" archive "$PY_REF" | tar -x -C "$RH_WORK/legacy" || return 1
  [[ -f "$RH_WORK/legacy/alembic.ini" ]] || { echo "$PY_REF has no alembic.ini: not a Python-era ref"; return 1; }
  chmod 755 "$RH_WORK/v3data"
  dc up -d postgres || return 1
  rh_wait 90 "postgres healthy" bash -c "[[ \"\$(docker inspect -f '{{.State.Health.Status}}' \$(docker compose -p '$RH_PROJECT' ps -q postgres) 2>/dev/null)\" == healthy ]]" || return 1
  v3_run owner 'uv run --frozen alembic upgrade head >/dev/null 2>&1; uv run --frozen alembic current 2>&1 | tail -n 1' \
    >"$RH_WORK/legacy-head.txt" 2>&1 || { echo "legacy alembic upgrade head failed:"; tail -n 20 "$RH_WORK/legacy-head.txt"; return 1; }
  # The login v3's application connects with in a real deployment: a non-super role in yupcha_app (created by Alembic).
  rh_psql "CREATE ROLE v3_app LOGIN PASSWORD '$V3_APP_PASSWORD' IN ROLE yupcha_app" >/dev/null || return 1
  RH_LEGACY_HEAD="$(rh_psql "SELECT version_num FROM alembic_version")"
  echo "$PY_REF built a Python-era database with $(rh_psql "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'") tables at Alembic revision $RH_LEGACY_HEAD"
  [[ -n "$RH_LEGACY_HEAD" ]]
}

seedv() { python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$SEEDJSON" "$1"; }
has() { grep -qF -- "$2" <<<"$1"; }
# job_state ID: status|executor|workspace_id|error of one queue row.
job_state() { rh_psql "SELECT status || '|' || executor || '|' || coalesce(workspace_id, '') || '|' || coalesce(error, '') FROM jobs WHERE id = $1"; }
# The same before the bridge: v3.0.0's jobs table has no executor column (every job is the Python worker's).
job_state_v3() { rh_psql "SELECT status || '|' || coalesce(workspace_id, '') || '|' || coalesce(error, '') FROM jobs WHERE id = $1"; }

seed_v3() {
  v3_run app 'uv run --frozen python /seed.py' >"$RH_WORK/seed.out" 2>&1 || { echo "v3 seeding failed:"; tail -n 25 "$RH_WORK/seed.out"; return 1; }
  tail -n 1 "$RH_WORK/seed.out"
  [[ -s "$SEEDJSON" ]] || { echo "seed.json missing"; return 1; }
  echo "v3 data dir: $(cd "$RH_WORK/v3data" && ls ./*.db 2>/dev/null | tr '\n' ' ')"
  # A default install keeps leads, outreach and signals in PostgreSQL: no SQLite fallback file may exist.
  if ls "$RH_WORK"/v3data/leads.db "$RH_WORK"/v3data/outreach.db "$RH_WORK"/v3data/signals.db "$RH_WORK"/v3data/workspaces/*/leads.db >/dev/null 2>&1; then
    echo "a SQLite lead/outreach/signal store was created: the seed did not follow the default PostgreSQL path"; return 1
  fi
  echo "v3 PostgreSQL rows: leads=$(rh_psql 'SELECT count(*) FROM leads') outreach_sequences=$(rh_psql 'SELECT count(*) FROM outreach_sequences') signals=$(rh_psql 'SELECT count(*) FROM signals')"
  echo "v3 rows: users=$(rh_psql 'SELECT count(*) FROM users') jobs=$(rh_psql 'SELECT count(*) FROM jobs') workbooks=$(rh_psql 'SELECT count(*) FROM workbooks') llm_usage_daily=$(rh_psql 'SELECT count(*) FROM llm_usage_daily')"
  ACME="$(seedv acme_ws)"; MAIN="$(seedv main_ws)"; ISO="$(seedv iso_ws)"
  REC_JOB="$(seedv recover_job)"; REC_WB="$(seedv recover_wb)"; CAN_JOB="$(seedv cancel_job)"; CAN_WB="$(seedv cancel_wb)"
  [[ "$(job_state_v3 "$REC_JOB")" == "pending|$ACME|" && "$(job_state_v3 "$CAN_JOB")" == "pending|$ACME|" ]] \
    || { echo "the two runs queued through v3's API are not pending jobs: $(job_state_v3 "$REC_JOB") / $(job_state_v3 "$CAN_JOB")"; return 1; }
  echo "v3 queued run_workbook jobs $REC_JOB and $CAN_JOB (pending, for the Python worker)"
}

# What an interrupted v3 leaves in the queue. The v3 services are stopped (the seed container is gone), as the
# upgrade instructions require. Job REC_JOB is put in the state of a job whose worker was killed mid-run, and
# loses its tenant column the way older Python rows lack it; one more pending job names no tenant at all.
interrupted_v3() {
  rh_psql "UPDATE jobs SET status = 'processing', started_at = now(), workspace_id = NULL WHERE id = $REC_JOB" >/dev/null || return 1
  ORPHAN_JOB="$(rh_psql "INSERT INTO jobs (type, payload, status, priority, created_at, next_run_at) VALUES ('run_workbook', '{}'::json, 'pending', 0, now(), now()) RETURNING id" | head -n 1)"
  [[ "$ORPHAN_JOB" =~ ^[0-9]+$ ]] || { echo "could not add the tenant-less job: $ORPHAN_JOB"; return 1; }
  rh_counts >"$RH_WORK/counts.v3" || return 1
  echo "job $REC_JOB: $(job_state_v3 "$REC_JOB") (killed mid-run, no tenant column); job $ORPHAN_JOB: $(job_state_v3 "$ORPHAN_JOB") (no tenant anywhere)"
  echo "recorded the row count of $(wc -l <"$RH_WORK/counts.v3") v3 tables"
}

# The `.env` a v3.0.0 install has (the variables v3.0.0's scripts/install.sh wrote) lacks two secrets the Go stack
# requires. Compose must say so instead of starting half a stack, and the documented fix (README, "Upgrade an
# existing Python installation", step 2) must be enough.
v3_env_needs_two_secrets() {
  local v3env="$RH_WORK/env.v3" out
  grep -Ev '^(INTERNAL_SERVICE_TOKEN|BROWSER_SERVICE_TOKEN|APP_ENV)=' "$RH_ENV" >"$v3env"
  if out="$(cd "$RH_ROOT" && docker compose -p "$RH_PROJECT" --env-file "$v3env" -f docker-compose.yml -f "$RH_OVERRIDE" config -q 2>&1)"; then
    echo "Compose accepted a v3.0.0 .env without INTERNAL_SERVICE_TOKEN and BROWSER_SERVICE_TOKEN"; return 1
  fi
  grep -q "INTERNAL_SERVICE_TOKEN\|BROWSER_SERVICE_TOKEN" <<<"$out" || { echo "Compose failed for another reason: $(tail -n 3 <<<"$out")"; return 1; }
  echo "with a v3.0.0 .env, Compose stops with: $(tail -n 1 <<<"$out" | cut -c1-150)"
  printf 'INTERNAL_SERVICE_TOKEN=%s\nBROWSER_SERVICE_TOKEN=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" >>"$v3env"
  out="$(cd "$RH_ROOT" && docker compose -p "$RH_PROJECT" --env-file "$v3env" -f docker-compose.yml -f "$RH_OVERRIDE" config -q 2>&1)" \
    || { echo "still refused after adding the two secrets as documented: $(tail -n 3 <<<"$out")"; return 1; }
  echo "after appending the two generated secrets (README step 2) the configuration is accepted"
}

# After an upgrade from Python the suppression list is normalised once (docs/go-port/runbooks/docker-compose.md).
suppressnorm_runs() {
  local out
  out="$(dc run --rm --no-deps --entrypoint /suppressnorm worker-go --dry-run 2>&1)" || { echo "suppressnorm --dry-run failed: $(tail -n 5 <<<"$out")"; return 1; }
  echo "--dry-run: $(grep -v 'Container \|Network \|Volume ' <<<"$out" | tail -n 2 | tr '\n' ' ' | cut -c1-220)"
  out="$(dc run --rm --no-deps --entrypoint /suppressnorm worker-go 2>&1)" || { echo "suppressnorm failed: $(tail -n 5 <<<"$out")"; return 1; }
  echo "run: $(grep -v 'Container \|Network \|Volume ' <<<"$out" | tail -n 1 | cut -c1-220)"
}

# Startup schema check: the Go binaries must refuse a database the Go migrator has not adopted. They connect as
# v3's own application role here, because the Go runtime login does not exist before `migrate` provisions it.
go_refuses_unmigrated() {
  local svc out rc
  for svc in api-go worker-go; do
    out="$(cd "$RH_ROOT" && timeout 120 docker compose -p "$RH_PROJECT" --env-file "$RH_ENV" -f docker-compose.yml -f "$RH_OVERRIDE" \
      run --rm --no-deps -e "DATABASE_URL=postgresql://v3_app:$V3_APP_PASSWORD@postgres:5432/yupcha" "$svc" 2>&1)"; rc=$?
    ((rc != 0)) || { echo "$svc started on the un-migrated v3 database"; return 1; }
    ((rc != 124)) || { echo "$svc neither started nor refused within 120 s: $(tail -n 5 <<<"$out")"; return 1; }
    grep -q "goose_db_version" <<<"$out" || { echo "$svc exited $rc but not on the schema check: $(grep -v 'Container \|Network \|Volume ' <<<"$out" | tail -n 5)"; return 1; }
    echo "$svc refused (exit $rc): $(grep -o 'goose_db_version[^"]*' <<<"$out" | head -n 1 | cut -c1-110)"
  done
}

go_migrator_bridges() {
  if ! dc run --rm migrate >"$RH_WORK/migrate.out" 2>&1; then
    echo "the Go migrator failed (Alembic head was $RH_LEGACY_HEAD):"
    grep -v "Container \|Network \|Volume " "$RH_WORK/migrate.out" | tail -n 10
    return 1
  fi
  grep -v "Container \|Network \|Volume " "$RH_WORK/migrate.out" | tail -n 4
  local goose latest
  goose="$(rh_psql "SELECT max(version_id) FROM goose_db_version")"
  latest="$(dc run --rm migrate version 2>/dev/null | grep -o 'latest=[0-9]*' | cut -d= -f2)"
  echo "goose_db_version: $goose (latest migration in the binary: $latest); alembic_version: $(rh_psql "SELECT version_num FROM alembic_version")"
  [[ "$(rh_psql "SELECT version_num FROM alembic_version")" == "e7b2c4d6f8a0" ]] || { echo "the bridge did not stamp e7b2c4d6f8a0"; return 1; }
  [[ -n "$latest" && "$goose" == "$latest" ]] || { echo "the database is at schema $goose, the binary's latest is '$latest'"; return 1; }
  local py; py="$(rh_psql "SELECT count(*) FROM jobs WHERE status='pending' AND executor='python'")"
  [[ "$py" == "0" ]] || { echo "$py pending job(s) still have executor 'python' after the bridge"; return 1; }
  echo "queue: pending jobs=$(rh_psql "SELECT count(*) FROM jobs WHERE status='pending' AND executor='go'") (all executor go), completed kept=$(rh_psql "SELECT count(*) FROM jobs WHERE status='completed'")"
  [[ "$(rh_psql "SELECT count(*) FROM jobs WHERE status='completed' AND type='collect'")" == "1" ]] || { echo "the completed v3 job was not kept"; return 1; }
  [[ "$(rh_psql "SELECT count(*) FROM jobs WHERE status='processing'")" == "0" ]] || { echo "a job is still 'processing' with no worker alive"; return 1; }
  [[ "$(job_state "$REC_JOB")" == "pending|go|$ACME|" ]] || { echo "interrupted job $REC_JOB was not re-queued with its tenant: $(job_state "$REC_JOB")"; return 1; }
  echo "interrupted job $REC_JOB: back in the queue for the Go worker, tenant restored from its payload ($(job_state "$REC_JOB"))"
  [[ "$(job_state "$CAN_JOB")" == "pending|go|$ACME|" ]] || { echo "queued job $CAN_JOB: $(job_state "$CAN_JOB")"; return 1; }
  [[ "$(job_state "$ORPHAN_JOB")" == "failed|python||cutover: no workspace_id and no entity to derive it from" ]] \
    || { echo "tenant-less job $ORPHAN_JOB was not failed with the cutover reason: $(job_state "$ORPHAN_JOB")"; return 1; }
  echo "tenant-less job $ORPHAN_JOB: failed with '$(job_state "$ORPHAN_JOB" | cut -d'|' -f4)'"
  [[ "$(rh_psql "SELECT value FROM app_settings WHERE key = '__collection_ledger_backend'")" == "postgres" ]] \
    || { echo "the collection ledger marker is not 'postgres'"; return 1; }
  echo "collection ledger marker: postgres"
}

import_v3() { # import_v3 [--dry-run]
  dc run --rm -v "$RH_WORK/v3data:/v3data:ro" migrate import-v3 --data-dir /v3data "$@" 2>&1 | grep -v "Container \|Network \|Volume "
  return "${PIPESTATUS[0]}"
}
import_dry() {
  import_v3 --dry-run || return 1
  [[ "$(rh_psql "SELECT count(*) FROM workspaces")" == "0" ]] || { echo "--dry-run wrote workspaces"; return 1; }
}
import_real() {
  import_v3 || return 1
  echo "--- second run (must insert nothing) ---"
  import_v3 || return 1
  [[ "$(rh_psql "SELECT count(*) FROM workspaces")" == "3" ]] || { echo "expected the 3 v3 workspaces, found $(rh_psql "SELECT count(*) FROM workspaces")"; return 1; }
}

# Nothing v3 kept in PostgreSQL may be lost by the bridge or the import: every table that existed in the v3
# database has the same number of rows (app_settings gains the imported provider keys and the ledger marker;
# alembic_version is restamped). Checked before any Go service starts, so nothing else has written yet.
rows_preserved() {
  rh_counts >"$RH_WORK/counts.go" || return 1
  python3 -I - "$RH_WORK/counts.v3" "$RH_WORK/counts.go" <<'PY'
import sys
load = lambda p: dict(line.strip().split("=", 1) for line in open(p) if "=" in line)
before, after = load(sys.argv[1]), load(sys.argv[2])
allowed = {"app_settings", "alembic_version"}
bad = [(t, n, after.get(t)) for t, n in sorted(before.items()) if t not in allowed and after.get(t) != n]
if bad:
    print("row counts changed across the upgrade (table, v3, now):", bad); sys.exit(1)
kept = {t: n for t, n in before.items() if n != "0" and t not in allowed}
print("all %d v3 tables kept their row counts; the non-empty ones: %s" % (len(before) - len(allowed & set(before)), ", ".join("%s=%s" % kv for kv in sorted(kept.items()))))
print("tables added by the upgrade: %d" % len(set(after) - set(before)))
PY
}

api_only_up() {
  dc up -d api-go nginx 2>&1 | tail -n 8; [[ "${PIPESTATUS[0]}" == "0" ]] || return 1
  rh_wait "${REHEARSAL_HEALTH_TIMEOUT:-240}" "/healthz through nginx" rh_healthz_ok || { dc ps -a; dc logs --no-color --tail 30 migrate api-go; return 1; }
  [[ -z "$(dc ps -q worker-go)" ]] || { echo "worker-go is running; the cancellation must happen before any worker"; return 1; }
  echo "api-go and nginx are up; worker-go and scheduler-go are not started yet"
}

cancel_queued_run() {
  RH_WS="$ACME"
  rh_req POST "/api/workbooks/$CAN_WB/stop" '{}' >/dev/null; rh_want 200 "POST /api/workbooks/$CAN_WB/stop" || return 1
  [[ "$(job_state "$CAN_JOB" | cut -d'|' -f1)" == "cancelled" ]] || { echo "job $CAN_JOB after stop: $(job_state "$CAN_JOB")"; return 1; }
  [[ "$(job_state "$REC_JOB" | cut -d'|' -f1)" == "pending" ]] || { echo "the other queued job changed: $(job_state "$REC_JOB")"; return 1; }
  echo "POST /api/workbooks/$CAN_WB/stop -> job $CAN_JOB is $(job_state "$CAN_JOB" | cut -d'|' -f1,4); job $REC_JOB still pending"
}

# wb_cells WORKBOOK: "company=<calc_len value or ->" per row, sorted, from the Go API's workbook detail.
wb_cells() {
  rh_req GET "/api/workbooks/$1" >/dev/null; rh_want 200 "GET /api/workbooks/$1" || return 1
  python3 -I - "$RH_WORK/req.out" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
out = []
for r in d["rows"]:
    data = r.get("data") or r
    cell = (r.get("enrichments") or {}).get("calc_len")
    if isinstance(cell, dict):
        cell = cell.get("value")
    if cell is None:
        cell = data.get("calc_len")
    out.append("%s=%s" % (data.get("company"), "-" if cell in (None, "") else cell))
print(";".join(sorted(out)))
PY
}

queued_run_recovered() {
  RH_WS="$ACME"
  local deadline=$((SECONDS + 120)) st
  while :; do
    st="$(job_state "$REC_JOB" | cut -d'|' -f1)"
    [[ "$st" == "pending" || "$st" == "processing" || "$st" == "retry" ]] || break
    ((SECONDS < deadline)) || { echo "job $REC_JOB still $st after 120 s"; dc logs --no-color --tail 30 worker-go; return 1; }
    sleep 1
  done
  [[ "$(job_state "$REC_JOB")" == "completed|go|$ACME|" ]] || { echo "job $REC_JOB: $(job_state "$REC_JOB")"; dc logs --no-color --tail 30 worker-go; return 1; }
  local cells; cells="$(wb_cells "$REC_WB")" || { echo "$cells"; return 1; }
  [[ "$cells" == "Queued Row Inc=14;Rehearsal Co=12" ]] || { echo "results of the recovered run: '$cells', expected 'Queued Row Inc=14;Rehearsal Co=12': $(head -c 600 "$RH_WORK/req.out")"; return 1; }
  echo "job $REC_JOB (queued by v3, interrupted) completed on the Go worker; results persisted and read back: $cells"
  [[ "$(job_state "$CAN_JOB" | cut -d'|' -f1)" == "cancelled" ]] || { echo "the cancelled job ran: $(job_state "$CAN_JOB")"; return 1; }
  cells="$(wb_cells "$CAN_WB")" || { echo "$cells"; return 1; }
  [[ "$cells" == "Queued Row Inc=-;Rehearsal Co=-" ]] || { echo "the cancelled run produced results: $cells"; return 1; }
  echo "job $CAN_JOB stayed cancelled and its workbook has no results: $cells"
  [[ "$(job_state "$ORPHAN_JOB" | cut -d'|' -f1)" == "failed" ]] || { echo "the tenant-less job changed: $(job_state "$ORPHAN_JOB")"; return 1; }
}

verify_through_go_api() {
  local conv body
  conv="$(seedv conversation_id)"
  RH_WS=""
  body="$(rh_api /api/workspaces)" || return 1
  { has "$body" "$ACME" && has "$body" "$ISO" && has "$body" "$MAIN"; } || { echo "the v3 workspaces are not all listed: $(head -c 300 <<<"$body")"; return 1; }
  echo "workspaces: the three v3 workspaces are listed"
  body="$(rh_api /api/leads -H "X-Workspace-Id: $ACME")" || return 1
  has "$body" "Rehearsal Co" || { echo "lead 'Rehearsal Co' not visible in workspace $ACME: $(head -c 300 <<<"$body")"; return 1; }
  { has "$body" "Main Workspace Co" || has "$body" "Isolated Co"; } && { echo "a lead of another workspace leaked into $ACME"; return 1; }
  echo "leads: 'Rehearsal Co' visible in its workspace, the other workspaces' leads are not"
  body="$(rh_api /api/outreach/sequences -H "X-Workspace-Id: $ACME")" || return 1
  has "$body" "Rehearsal sequence" || { echo "outreach sequence not listed: $(head -c 300 <<<"$body")"; return 1; }
  [[ "$(rh_psql "SELECT (SELECT count(*) FROM outreach_enrollments) || '/' || (SELECT count(*) FROM signals)")" == "1/1" ]] \
    || { echo "enrollment/signal counts are not 1/1"; return 1; }
  echo "outreach: the sequence is listed, its enrollment and the signal survived (kept in PostgreSQL by the bridge)"
  body="$(rh_api /api/functions)" || return 1
  has "$body" "Rehearsal function" || { echo "function not listed: $(head -c 300 <<<"$body")"; return 1; }
  echo "functions: 'Rehearsal function' listed"
  body="$(rh_api /api/copilotkit/conversations -H "X-Workspace-Id: $ACME")" || return 1
  has "$body" "$conv" || { echo "conversation $conv not listed: $(head -c 300 <<<"$body")"; return 1; }
  body="$(rh_api "/api/copilotkit/conversations/$conv" -H "X-Workspace-Id: $ACME")" || return 1
  { has "$body" "hello from v3" && has "$body" "hello back"; } || { echo "chat messages missing: $(head -c 300 <<<"$body")"; return 1; }
  echo "chat: conversation and both messages readable"
  body="$(rh_api /api/settings/providers)" || return 1
  local mask; mask="$(rh_json "[p for p in d['providers'] if p['id']=='anthropic'][0]['api_key_masked']" <<<"$body")"
  # The mask is derived from the stored value: first 8 characters, four bullets, last 4.
  [[ "$mask" == "${V3_PROVIDER_KEY:0:8}••••${V3_PROVIDER_KEY: -4}" ]] || { echo "saved provider key reads back as '$mask'"; return 1; }
  echo "providers: the saved anthropic key is read back (masked: $mask)"
}

# The workspace secret v3 stored encrypted: the Go API must report it as set by the workspace it belongs to and by
# no other, never echo it, and the stored value must still be the ciphertext v3 wrote (same SECRET_KEY decrypts it).
workspace_secret() {
  local body src other
  # This route takes the workspace from ?workspace_id= (as in v3.0.0), not from X-Workspace-Id.
  body="$(rh_api "/api/settings/workspace-integrations?workspace_id=$ACME")" || return 1
  has "$body" "$V3_WS_SECRET" && { echo "workspace secret returned in clear text"; return 1; }
  src="$(rh_json "d['workspace_id'] + '|' + [f['source'] for i in d['integrations'] if i['id']=='hubspot' for f in i['fields'] if f['key']=='HUBSPOT_TOKEN'][0]" <<<"$body")"
  [[ "$src" == "$ACME|workspace" ]] || { echo "HUBSPOT_TOKEN in $ACME reads '$src', expected source 'workspace': $(head -c 400 <<<"$body")"; return 1; }
  body="$(rh_api "/api/settings/workspace-integrations?workspace_id=$MAIN")" || return 1
  other="$(rh_json "d['workspace_id'] + '|' + [f['source'] for i in d['integrations'] if i['id']=='hubspot' for f in i['fields'] if f['key']=='HUBSPOT_TOKEN'][0]" <<<"$body")"
  [[ "$other" == "$MAIN|unset" ]] || { echo "HUBSPOT_TOKEN in the main workspace reads '$other', expected source 'unset'"; return 1; }
  [[ "$(rh_psql "SELECT count(*) FROM workspace_settings s WHERE s.workspace_id = '$ACME' AND s::text LIKE '%enc:v1:%'")" -ge 1 ]] \
    || { echo "no enc:v1: ciphertext in workspace_settings for $ACME"; return 1; }
  [[ "$(rh_psql "SELECT count(*) FROM workspace_settings s WHERE s::text LIKE '%$V3_WS_SECRET%'")" == "0" ]] || { echo "the secret is stored in clear text"; return 1; }
  echo "workspace secret: HUBSPOT_TOKEN is 'workspace' in its workspace, 'unset' in another, stored as enc:v1: ciphertext, never echoed"
}

accounting() {
  local body
  body="$(rh_api /api/settings/llm-usage -H "X-Workspace-Id: $ACME")" || return 1
  [[ "$(rh_json "'%s|%s' % (d['all_time_calls'], d['all_time_tokens'])" <<<"$body")" == "7|1234" ]] \
    || { echo "v3 LLM usage does not read back as 7 calls / 1234 tokens: $(head -c 300 <<<"$body")"; return 1; }
  body="$(rh_api /api/settings/llm-usage -H "X-Workspace-Id: $MAIN")" || return 1
  [[ "$(rh_json "'%s|%s' % (d['all_time_calls'], d['all_time_tokens'])" <<<"$body")" == "0|0" ]] \
    || { echo "another workspace sees usage: $(head -c 300 <<<"$body")"; return 1; }
  echo "LLM usage written by v3 reads back for its workspace (7 calls, 1234 tokens) and is 0 for another"
}

# A v3 member of Acme only, signing in with the v3 password after the upgrade.
member_isolation() {
  local code tok body
  code="$(curl -s -o "$RH_WORK/member.json" -w '%{http_code}' --max-time 30 --data-urlencode "username=member" --data-urlencode "password=$MEMBER_PASSWORD" "$RH_BASE/auth/token")"
  [[ "$code" == "200" ]] || { echo "member login -> HTTP $code: $(cat "$RH_WORK/member.json")"; return 1; }
  tok="$(rh_json "d['access_token']" <"$RH_WORK/member.json")"
  mget() { curl -s -o "$RH_WORK/member.out" -w '%{http_code}' --max-time 30 -H "Authorization: Bearer $tok" "${@:2}" "$RH_BASE$1"; }
  code="$(mget /api/workspaces)"; body="$(cat "$RH_WORK/member.out")"
  [[ "$code" == "200" ]] && has "$body" "$ACME" || { echo "member does not see their own workspace ($code): $(head -c 300 <<<"$body")"; return 1; }
  has "$body" "$ISO" && { echo "member is shown a workspace they do not belong to"; return 1; }
  code="$(mget /api/leads -H "X-Workspace-Id: $ACME")"; body="$(cat "$RH_WORK/member.out")"
  [[ "$code" == "200" ]] && has "$body" "Rehearsal Co" || { echo "member cannot read their own workspace's leads ($code)"; return 1; }
  local path
  for path in /api/leads /api/workbooks/ /api/outreach/sequences /api/settings/llm-usage; do
    code="$(mget "$path" -H "X-Workspace-Id: $ISO")"; body="$(cat "$RH_WORK/member.out")"
    [[ "$code" == "403" || "$code" == "404" ]] || { echo "member GET $path in a foreign workspace -> $code, wanted 403"; return 1; }
    has "$body" "Isolated Co" && { echo "foreign lead leaked through $path"; return 1; }
  done
  code="$(mget "/api/workbooks/$REC_WB" -H "X-Workspace-Id: $ISO")"
  [[ "$code" == "403" || "$code" == "404" ]] || { echo "workbook of another workspace -> $code"; return 1; }
  # The same request as the admin succeeds, so the refusals above are about membership, not a broken route.
  body="$(rh_api /api/leads -H "X-Workspace-Id: $ISO")" || return 1
  has "$body" "Isolated Co" || { echo "the admin cannot read 'Isolated Co' either: the negative check proves nothing"; return 1; }
  echo "member (v3 account, v3 password): sees only their workspace; 4 routes refuse a foreign X-Workspace-Id; the admin can read it"
}

# Row-level security as the Go runtime database role, on tables the bridge upgraded in place.
runtime_rls() {
  local pw flags t n all
  pw="$(grep '^YUPCHA_RUNTIME_DB_PASSWORD=' "$RH_ENV" | cut -d= -f2)"
  rt() { dc exec -T -e "PGPASSWORD=$pw" postgres psql -h 127.0.0.1 -U yupcha_runtime -d yupcha -v ON_ERROR_STOP=1 -At -c "$1" | tail -n 1; }
  flags="$(rh_psql "SELECT rolsuper::text || '|' || rolbypassrls::text FROM pg_roles WHERE rolname = 'yupcha_runtime'")"
  [[ "$flags" == "false|false" ]] || { echo "yupcha_runtime is superuser/bypassrls: $flags"; return 1; }
  # `jobs` is not in this list on purpose: the queue is one table the worker claims from across workspaces, so it
  # carries no row-level security; routes and handlers scope it with an explicit workspace predicate (the
  # cancellation step above goes through one).
  for t in leads workbooks workbook_rows llm_usage_daily outreach_sequences outreach_enrollments signals workspace_settings chat_conversations; do
    all="$(rh_psql "SELECT count(*) FROM $t")"
    n="$(rt "SELECT count(*) FROM $t")" || { echo "runtime role cannot query $t"; return 1; }
    [[ "$n" == "0" ]] || { echo "$t: the runtime role sees $n rows with no workspace set"; return 1; }
    n="$(rt "SELECT set_config('app.workspace_id', '$ACME', false); SELECT count(*) FROM $t WHERE workspace_id IS DISTINCT FROM '$ACME'")" || return 1
    [[ "$n" == "0" ]] || { echo "$t: the runtime role scoped to $ACME sees $n rows of other workspaces"; return 1; }
    n="$(rt "SELECT set_config('app.workspace_id', '$ACME', false); SELECT count(*) FROM $t")"
    echo "$t: owner sees $all rows; runtime role sees 0 unscoped, $n scoped to its workspace, 0 of others"
  done
  # Informational, for review at each release: tables that carry a workspace_id but are not under forced RLS.
  echo "tables with a workspace_id column and no forced row-level security: $(rh_psql "SELECT coalesce(string_agg(c.relname, ', ' ORDER BY c.relname), 'none') FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace WHERE ns.nspname = 'public' AND c.relkind = 'r' AND NOT c.relforcerowsecurity AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'workspace_id' AND NOT a.attisdropped)")"
}

rh_step "build or reuse the stack images"                                  rh_build
rh_step "build a Python-era database with $PY_REF's own Alembic"           legacy_database
rh_step "seed it through $PY_REF's own API and code"                       seed_v3
rh_step "leave the queue as an interrupted v3 would"                       interrupted_v3
rh_step "a v3.0.0 .env needs the two new secrets, as documented"           v3_env_needs_two_secrets
rh_step "Go API and worker refuse the un-migrated database"                go_refuses_unmigrated
rh_step "Go migrator bridges and adopts the database, re-queues the jobs"  go_migrator_bridges
rh_step "import-v3 --dry-run writes nothing and reports"                   import_dry
rh_step "import-v3 copies the SQLite stores (twice: idempotent)"           import_real
rh_step "no v3 PostgreSQL row was lost (per-table counts)"                 rows_preserved
rh_step "start the API on the upgraded database, without a worker"         api_only_up
rh_step "the v3 admin logs in with the v3 password"                        rh_login
rh_step "cancel one queued v3 run through the Go API"                      cancel_queued_run
rh_step "start the whole stack"                                            rh_up
rh_step "stack becomes healthy"                                            rh_wait_healthy
rh_step "the other queued v3 run completes on the Go worker"               queued_run_recovered
rh_step "suppressnorm runs on the upgraded database"                       suppressnorm_runs
rh_step "every seeded item is visible through the Go API"                  verify_through_go_api
rh_step "the encrypted workspace secret belongs to its workspace only"     workspace_secret
rh_step "v3 usage accounting reads back per workspace"                     accounting
rh_step "tenant isolation: a v3 member cannot read another workspace"      member_isolation
rh_step "tenant isolation: row-level security as the runtime role"         runtime_rls
rh_step "UI index is served"                                               rh_check_ui
rh_info "elapsed $((SECONDS - START))s"
rh_finish
