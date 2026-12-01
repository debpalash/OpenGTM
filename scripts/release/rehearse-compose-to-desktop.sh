#!/usr/bin/env bash
# Compose-to-Desktop migration rehearsal (desktop roadmap, phase 7): on a rehearsal stack with seeded data and a
# saved provider key, take the documented `pg_dump -Fc` backup, then import it into an empty OpenGTM Desktop
# engine with the CLI's import code (`opengtm engine import-server`) and verify that every table has the same
# row count, that jobs stay paused until released, that the admin logs in with the old password, that the
# seeded workbook reads back and that the saved provider key still decrypts with the server's SECRET_KEY.
# It also checks the refusals: an archive from a newer schema, and a destination that already has data.
#
#   scripts/release/rehearse-compose-to-desktop.sh
#
# The desktop engine runs in a container from the desktop runtime image (apps/native: `npm run build:engine`),
# with this checkout's engine.py and maintenance.py copied over the image's. On Windows the same files run in
# the private WSL distribution; the WSL transport itself is not part of this rehearsal.
#
# Environment: see rehearse-install.sh, plus REHEARSAL_DESKTOP_IMAGE (default opengtm-desktop-runtime:local).
# Needs node in addition to the tools the other rehearsals use.
set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/rehearsal-lib.sh"

command -v node >/dev/null || { echo "rehearsal: node is required" >&2; exit 2; }
DESKTOP_IMAGE="${REHEARSAL_DESKTOP_IMAGE:-opengtm-desktop-runtime:local}"
docker image inspect "$DESKTOP_IMAGE" >/dev/null 2>&1 || { echo "rehearsal: $DESKTOP_IMAGE is missing; run 'npm run build:engine' in apps/native" >&2; exit 2; }

rh_init "Compose to Desktop migration rehearsal"
START=$SECONDS
DESKTOP="$RH_PROJECT-desktop"
DESKTOP_API="http://127.0.0.1:43123"
STATE="/var/lib/opengtm-desktop"
PROVIDER="anthropic"
SAVED_KEY="sk-rehearsal-$(rh_rand 12)-KEYEND"
EXPECT_MASK="${SAVED_KEY:0:8}••••${SAVED_KEY: -4}"
DUMP="$RH_WORK/yupcha.dump"
NEWER="$RH_WORK/yupcha-newer.dump"
RH_SECRET_NOTE="the desktop engine keeps the server's SECRET_KEY from the env file given to the import; every other engine credential is new"

desk_teardown() {
  local rc=$?
  [[ "${REHEARSAL_KEEP:-}" == "1" ]] || docker rm -f "$DESKTOP" >/dev/null 2>&1
  (exit "$rc"); rh_teardown
}
trap desk_teardown EXIT

# desk <command...>: run a command as root in the desktop container. Git Bash must not rewrite its paths.
desk() { MSYS_NO_PATHCONV=1 docker exec "$DESKTOP" "$@"; }
desk_api() {
  local path="$1"; shift
  desk curl -sS --fail-with-body --max-time 30 ${DESK_TOKEN:+-H "Authorization: Bearer $DESK_TOKEN"} "$@" "$DESKTOP_API$path"
}
desk_engine() { desk /usr/local/bin/python /opt/opengtm/engine.py "$@"; }
desk_maintenance() { desk /usr/local/bin/python /opt/opengtm/maintenance.py "$@"; }
desk_import() { node "$RH_ROOT/apps/native/scripts/rehearse-server-import.mjs" "$DESKTOP" "$@"; }
desk_state() { desk ls -A "$STATE" | tr '\n' ' '; }

save_provider_key() {
  local body got
  body="$(python3 -I -c 'import json,sys; print(json.dumps({"api_key":sys.argv[1]}))' "$SAVED_KEY")"
  rh_api "/api/settings/providers/$PROVIDER" -X PUT -H 'Content-Type: application/json' -d "$body" >/dev/null || return 1
  got="$(rh_api /api/settings/providers | rh_json "[p for p in d['providers'] if p['id']=='$PROVIDER'][0]['api_key_masked']")" || return 1
  [[ "$got" == "$EXPECT_MASK" ]] || { echo "saved $PROVIDER key reads back as '$got', expected '$EXPECT_MASK'"; return 1; }
  echo "server: $PROVIDER api_key_masked = $got"
}

quiesce_and_count() {
  dc stop api-go worker-go scheduler-go || return 1
  rh_counts | LC_ALL=C sort >"$RH_WORK/counts.server" || return 1
  [[ "$(wc -l <"$RH_WORK/counts.server")" -ge 50 ]] || { echo "unexpectedly few tables counted"; return 1; }
  grep -E '^(users|workspaces|workspace_members|workbooks|workbook_rows|app_settings|goose_db_version)=' "$RH_WORK/counts.server" | tr '\n' ' '
  echo
}

take_backups() {
  dc exec -T postgres pg_dump -U yupcha -d yupcha -Fc >"$DUMP" || return 1
  # The same database as a later release would leave it: one migration this desktop engine does not have.
  rh_psql "INSERT INTO goose_db_version (version_id, is_applied) VALUES (999999, true)" >/dev/null || return 1
  dc exec -T postgres pg_dump -U yupcha -d yupcha -Fc >"$NEWER" || return 1
  rh_psql "DELETE FROM goose_db_version WHERE version_id = 999999" >/dev/null || return 1
  [[ -s "$DUMP" && -s "$NEWER" ]] || { echo "a dump is empty"; return 1; }
  echo "pg_dump -Fc: $(du -h "$DUMP" | cut -f1); and a copy stamped with schema version 999999"
}

desktop_container() {
  MSYS_NO_PATHCONV=1 docker run -d --name "$DESKTOP" --network none --entrypoint /bin/sleep "$DESKTOP_IMAGE" infinity >/dev/null || return 1
  local f
  for f in engine.py maintenance.py; do
    (cd "$RH_ROOT/apps/native/engine" && MSYS_NO_PATHCONV=1 docker cp "$f" "$DESKTOP:/opt/opengtm/$f") >/dev/null || return 1
  done
  desk chmod 755 /opt/opengtm/engine.py || return 1
  [[ "$(desk_engine status)" == "stopped" ]] || { echo "the engine is not stopped"; return 1; }
  echo "container $DESKTOP from $DESKTOP_IMAGE, no network, engine code from this checkout, no workspace"
}

refuse_newer_schema() {
  local out
  if out="$(desk_import "$NEWER" "$RH_ENV" 2>&1)"; then echo "an archive at schema version 999999 was accepted: $out"; return 1; fi
  grep -q "newer than this OpenGTM Desktop supports" <<<"$out" || { echo "unexpected refusal: $out"; return 1; }
  [[ "$(desk_state)" == "engine.lock " ]] || { echo "the refused import left state behind: $(desk_state)"; return 1; }
  echo "refused: $out"
}

import_server() {
  desk_import "$DUMP" "$RH_ENV" >"$RH_WORK/import.json" || return 1
  python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1], encoding="utf-8")); print(json.dumps(d["schema"])); open(sys.argv[2],"w",newline="\n").write("".join(f"{k}={v}\n" for k,v in d["tables"].items()))' \
    "$RH_WORK/import.json" "$RH_WORK/counts.import" || return 1
  LC_ALL=C sort -o "$RH_WORK/counts.desktop" "$RH_WORK/counts.import"
  [[ "$(desk_state)" == "engine.lock restore-pending " ]] || { echo "unexpected engine state: $(desk_state)"; return 1; }
}

counts_match() {
  if ! diff -u "$RH_WORK/counts.server" "$RH_WORK/counts.desktop"; then echo "row counts differ after the import"; return 1; fi
  echo "all $(wc -l <"$RH_WORK/counts.desktop") public tables have identical row counts (counted before any desktop service started)"
}

refuse_second_import() {
  local out
  if out="$(desk_import "$DUMP" "$RH_ENV" 2>&1)"; then echo "a second import was accepted"; return 1; fi
  grep -q "newly provisioned engine" <<<"$out" || { echo "unexpected refusal: $out"; return 1; }
  echo "refused: $out"
}

desk_ready() { [[ "$(desk_engine status)" == "ready" ]]; }

engine_start() {
  MSYS_NO_PATHCONV=1 docker exec -d "$DESKTOP" /usr/local/bin/python /opt/opengtm/engine.py serve || return 1
  rh_wait "${REHEARSAL_HEALTH_TIMEOUT:-240}" "the desktop engine" desk_ready \
    || { desk sh -c "tail -n 20 $STATE/*.log"; return 1; }
  echo "engine ready; state: $(desk_state)"
}

jobs_paused() {
  desk test -e "$STATE/jobs-paused" || { echo "jobs-paused is missing"; return 1; }
  desk test -e "$STATE/api.log" || { echo "the API did not start"; return 1; }
  if desk test -e "$STATE/worker.log" || desk test -e "$STATE/scheduler.log"; then echo "the worker or scheduler started"; return 1; fi
  echo "the API is running; the worker and scheduler were not started"
}

desk_login() {
  local status out
  status="$(desk_api /auth/setup/status)" || return 1
  [[ "$(echo "$status" | rh_json "d['setup_required']")" == "False" ]] || { echo "setup is open after the import: $status"; return 1; }
  out="$(DESK_TOKEN="" desk_api /auth/token --data-urlencode "username=$RH_USER" --data-urlencode "password=$RH_PASSWORD")" || { echo "$out"; return 1; }
  DESK_TOKEN="$(echo "$out" | rh_json "d['access_token']")"
  [[ "$(desk_api /auth/me | rh_json "d['username']")" == "$RH_USER" ]] || { echo "GET /auth/me did not return $RH_USER"; return 1; }
  echo "setup is closed; logged in as $RH_USER with the server password"
}

desk_workbook() {
  local detail
  detail="$(desk_api /api/workbooks/demo-zero-key-firstrun)" || { echo "$detail"; return 1; }
  [[ "$(echo "$detail" | rh_json "'%s|%d|%d|%d' % (d['workbook']['name'], len(d['rows']), d['total_rows'], len(d['workbook']['columns_config']))")" \
    == "Demo — Zero-Key Enrichment|25|25|10" ]] || { echo "unexpected demo workbook detail: $(echo "$detail" | head -c 300)"; return 1; }
  echo "the demo workbook returns 25 rows and 10 columns"
}

desk_provider_key() {
  local got
  got="$(desk_api /api/settings/providers | rh_json "[p for p in d['providers'] if p['id']=='$PROVIDER'][0]['api_key_masked']")" || return 1
  [[ "$got" == "$EXPECT_MASK" ]] || { echo "saved $PROVIDER key reads back as '$got', expected '$EXPECT_MASK'"; return 1; }
  echo "desktop: $PROVIDER api_key_masked = $got (decrypted with the server's SECRET_KEY)"
}

release_jobs() {
  desk_engine stop || return 1
  desk_maintenance resume-restored-jobs || return 1
  engine_start || return 1
  desk test -e "$STATE/worker.log" && desk test -e "$STATE/scheduler.log" || { echo "the worker or scheduler did not start"; return 1; }
  if desk test -e "$STATE/jobs-paused"; then echo "jobs-paused is still present"; return 1; fi
  [[ "$(desk_api /auth/me | rh_json "d['username']")" == "$RH_USER" ]] || { echo "the session did not survive the restart"; return 1; }
  echo "after resume-restored-jobs the worker and scheduler run, and the earlier session is still valid"
}

rh_step "build or reuse the stack images"                           rh_build
rh_step "start the default stack from clean volumes"                rh_up
rh_step "stack becomes healthy"                                     rh_wait_healthy
rh_step "first-run setup through the API"                           rh_first_run_setup
rh_step "log in"                                                    rh_login
rh_step "seed the demo workbook"                                    rh_seed_demo
rh_step "check the seeded workbook through the API"                 rh_check_demo_workbook
rh_step "save a provider key (encrypted secret) and read it back"   save_provider_key
rh_step "stop writers and record per-table row counts"              quiesce_and_count
rh_step "take the server backup (pg_dump -Fc)"                      take_backups
rh_step "start an empty desktop engine container"                   desktop_container
rh_step "import refuses an archive from a newer schema"             refuse_newer_schema
rh_step "import the server backup with the server's env file"       import_server
rh_step "row counts of every table match the server"                counts_match
rh_step "a second import is refused (destination has data)"         refuse_second_import
rh_step "start the desktop engine on the imported workspace"        engine_start
rh_step "imported jobs are paused"                                  jobs_paused
rh_step "server admin logs in on desktop (setup is closed)"         desk_login
rh_step "demo workbook reads back on desktop"                       desk_workbook
rh_step "saved provider key still decrypts on desktop"              desk_provider_key
rh_step "resume-restored-jobs starts the worker and scheduler"      release_jobs
rh_info "elapsed $((SECONDS - START))s"
rh_finish
