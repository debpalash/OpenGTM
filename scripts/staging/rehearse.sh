#!/usr/bin/env bash
# Staging rehearsal helper for the OpenGTM v4.0.0 release (issue #120).
# Runbook: docs/releases/staging-rehearsal.md. Evidence template: docs/releases/staging-rehearsal-evidence-template.md
#
# Automates the deterministic parts of the rehearsal on ONE DISPOSABLE Linux host (a rented VPS): install from the
# published GHCR tags, digest verification, health checks, first-admin setup, demo seed, a light live smoke,
# backup (pg_dump + data directory), restore into a fresh volume with a row-count comparison, an optional in-place
# restore (the documented recovery path), and evidence collection. The v3.0.0 -> v4.0.0 upgrade is NOT scripted:
# it is guided manual steps in the runbook (the drain and the data are the operator's).
#
# It never runs on a host you care about: it refuses unless REHEARSAL_DISPOSABLE_HOST=yes, refuses on non-Linux,
# remote Docker contexts and hosts running containers from other projects. It uses fixtures and the zero-key demo
# only; do not put real provider keys or customer data on the host.
#
# Usage: scripts/staging/rehearse.sh <command>
#   all              preflight, checkout, digests, configure, up, health, setup, seed, smoke, fixtures, backup,
#                    restore, evidence (everything below except restore-inplace and teardown)
#   preflight        host checks only
#   checkout         clone the repository at the release tag into $REHEARSAL_DIR (default ~/opengtm)
#   digests          read the digests from the GitHub release notes (or $REHEARSAL_DIGESTS_FILE) and compare them
#                    with what GHCR serves (docker buildx imagetools inspect)
#   configure        write .env (via scripts/install.sh) and the digest-pinned image references
#   up               pull the pinned images and start the stack without building
#   health           container states, /healthz, /health version, no public database/Redis ports
#   setup            first-admin setup with the logged one-time token, login, setup closed
#   seed             demo workbook (zero-key, no enrichment run) and read-back
#   smoke            light live checks: auth refusals, REST, SSE ticket and stream, MCP token
#   fixtures         the repository's fixture smoke (scripts/release/rehearse-smoke.sh) on the PUBLISHED images
#   backup           pg_dump -Fc, data directory tar, .env copy, per-table row counts
#   restore          restore the dump into a separate, empty project and compare row counts
#   restore-inplace  destroy this stack's volumes and restore the dump (needs REHEARSAL_CONFIRM_DESTROY=yes)
#   evidence         collect host facts, versions, digests, logs and counts
#   teardown         docker compose down -v (needs REHEARSAL_CONFIRM_DESTROY=yes)
#
# Environment (all optional except the first):
#   REHEARSAL_DISPOSABLE_HOST=yes   required: you confirm this host may be wiped
#   REHEARSAL_DIR                   deployment checkout (default $HOME/opengtm)
#   REHEARSAL_EVIDENCE_ROOT         where rehearsal-evidence/ lives (default ./rehearsal-evidence)
#   REHEARSAL_NEW_RUN=1             start a new timestamped evidence directory instead of reusing "latest"
#   REHEARSAL_DIGESTS_FILE          lines "<name> sha256:<64 hex>" (api worker scheduler migrate mcp browser)
#                                   instead of reading the release notes
#   REHEARSAL_APP_ENV               APP_ENV written to .env (default production)
#   REHEARSAL_RUN_FIXTURES=0        skip the fixtures step in "all"
#   REHEARSAL_CONFIRM_DESTROY=yes   required by restore-inplace and teardown
#   REHEARSAL_ALLOW_FOREIGN_CONTAINERS=yes   accept running containers of other Compose projects
#   OPENGTM_TAG                     release tag (default v4.0.0)
#   OPENGTM_EXPECTED_COMMIT         commit the tag must resolve to (default: the v4.0.0 release commit)
set -euo pipefail

TAG="${OPENGTM_TAG:-v4.0.0}"
EXPECTED_COMMIT="${OPENGTM_EXPECTED_COMMIT:-e16360c98cc3b87bfe33f41e4515d671e999f818}"
REPO_URL="${OPENGTM_REPOSITORY_URL:-https://github.com/debpalash/OpenGTM.git}"
RELEASE_API="${OPENGTM_RELEASE_API:-https://api.github.com/repos/debpalash/OpenGTM/releases/tags/$TAG}"
REGISTRY="${OPENGTM_REGISTRY:-ghcr.io/debpalash}"
IMAGES=(api worker scheduler migrate mcp browser)
TARGET_DIR="${REHEARSAL_DIR:-$HOME/opengtm}"
EVIDENCE_ROOT="${REHEARSAL_EVIDENCE_ROOT:-$PWD/rehearsal-evidence}"
BASE_URL="${REHEARSAL_BASE_URL:-http://127.0.0.1:3000}"
API_URL="${REHEARSAL_API_URL:-http://127.0.0.1:8001}"
RESTORE_PROJECT="opengtm-restorecheck"
RESTORE_PG_PORT="${REHEARSAL_RESTORE_PG_PORT:-15432}"
RESTORE_SUBNET="${REHEARSAL_RESTORE_SUBNET:-172.29.253.0/24}"
HEALTH_TIMEOUT="${REHEARSAL_HEALTH_TIMEOUT:-300}"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
STATE_DIR="$EVIDENCE_ROOT/.state"   # secrets and backups: never copied into the evidence directory
EVD=""
FAILED=0

# ---------------------------------------------------------------------------------------------------- helpers

die() { echo "rehearse: $*" >&2; exit 2; }

PYJGET='
import json, sys
v = json.load(sys.stdin)
for k in sys.argv[1].split("."):
    v = v[k]
print(v)
'
jget() { python3 -I -c "$PYJGET" "$1"; }

init_evidence() {
  [[ -n "$EVD" ]] && return 0
  mkdir -p "$EVIDENCE_ROOT" "$STATE_DIR"
  chmod 700 "$STATE_DIR"
  if [[ -n "${REHEARSAL_EVIDENCE_DIR:-}" ]]; then
    EVD="$REHEARSAL_EVIDENCE_DIR"
  elif [[ -L "$EVIDENCE_ROOT/latest" && "${REHEARSAL_NEW_RUN:-}" != "1" ]]; then
    EVD="$(cd -- "$EVIDENCE_ROOT/latest" && pwd)"
  else
    EVD="$EVIDENCE_ROOT/$(date -u +%Y%m%dT%H%M%SZ)"
    mkdir -p "$EVD"
    ln -sfn "$EVD" "$EVIDENCE_ROOT/latest"
  fi
  mkdir -p "$EVD"
  touch "$EVD/results.tsv" "$EVD/rehearse.log"
}

log() { init_evidence; printf '%s %s\n' "$(date -u +%H:%M:%SZ)" "$*" | tee -a "$EVD/rehearse.log" >&2; }

# record PASS|FAIL <name> <detail>: one line in results.tsv, one on the console.
record() {
  init_evidence
  local status="$1" name="$2" detail="${3:-}"
  detail="$(printf '%s' "$detail" | tr '\n\t' '  ' | cut -c1-400)"
  printf '%s\t%s\t%s\t%s\n' "$(date -u +%FT%TZ)" "$status" "$name" "$detail" >>"$EVD/results.tsv"
  log "$status  $name${detail:+ -- $detail}"
  [[ "$status" == "FAIL" ]] && FAILED=$((FAILED + 1))
  return 0
}

# check <name> <function> [args]: runs the function, records PASS/FAIL with its output. The function must use
# `|| return 1` itself: errexit is off inside an `if` condition.
check() {
  local name="$1" out; shift
  if out="$("$@" 2>&1)"; then record PASS "$name" "$out"; else record FAIL "$name" "$out"; fi
}

finish() {
  init_evidence
  echo
  echo "Results so far ($EVD/results.tsv): $(grep -c $'	PASS	' "$EVD/results.tsv" || true) PASS, $(grep -c $'	FAIL	' "$EVD/results.tsv" || true) FAIL"
  if ((FAILED > 0)); then echo "RESULT: FAIL ($FAILED check(s) failed in this command)"; exit 1; fi
  echo "RESULT: PASS"
}

dc() { (cd -- "$TARGET_DIR" && docker compose "$@"); }
# dcp <project> ...: the same files and .env, another project name (the restore check).
dcp() { local p="$1"; shift; (cd -- "$TARGET_DIR" && docker compose -p "$p" "$@"); }

env_get() { # env_get KEY: the last value of KEY in the deployment .env
  sed -n "s/^$1=//p" "$TARGET_DIR/.env" | tail -n 1
}

pg_user() { local v; v="$(env_get POSTGRES_USER)"; echo "${v:-yupcha}"; }
pg_db() { local v; v="$(env_get POSTGRES_DB)"; echo "${v:-yupcha}"; }

# psql_in <project|-> <sql>
psql_in() {
  local proj="$1" sql="$2"
  if [[ "$proj" == "-" ]]; then
    dc exec -T postgres psql -U "$(pg_user)" -d "$(pg_db)" -v ON_ERROR_STOP=1 -At -c "$sql"
  else
    dcp "$proj" exec -T postgres psql -U "$(pg_user)" -d "$(pg_db)" -v ON_ERROR_STOP=1 -At -c "$sql"
  fi
}

# Row count of every table in public, one "table=count" line each (same query as scripts/release/rehearsal-lib.sh).
COUNT_SQL="SELECT table_name || '=' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1"
counts() { psql_in "$1" "$COUNT_SQL"; }

wait_postgres() { # wait_postgres <project|->
  local proj="$1" i
  for ((i = 0; i < 60; i++)); do
    if [[ "$proj" == "-" ]]; then
      dc exec -T postgres pg_isready -U "$(pg_user)" -d "$(pg_db)" >/dev/null 2>&1 && return 0
    else
      dcp "$proj" exec -T postgres pg_isready -U "$(pg_user)" -d "$(pg_db)" >/dev/null 2>&1 && return 0
    fi
    sleep 2
  done
  return 1
}

create_roles() { # the dump's GRANTs name two cluster-level roles that a one-database dump does not carry
  psql_in "$1" "CREATE ROLE yupcha_app NOLOGIN" >/dev/null || return 1
  psql_in "$1" "CREATE ROLE yupcha_runtime NOLOGIN" >/dev/null || return 1
}

latest_backup() { ls -1t "$STATE_DIR"/backups/opengtm-*.dump 2>/dev/null | head -n 1; }

require_confirm_destroy() {
  [[ "${REHEARSAL_CONFIRM_DESTROY:-}" == "yes" ]] || die "this command deletes the stack's volumes; set REHEARSAL_CONFIRM_DESTROY=yes"
}

# -------------------------------------------------------------------------------------------------- preflight

cmd_preflight() {
  [[ "$(uname -s)" == "Linux" ]] || die "Linux only (this is $(uname -s)); use the VPS, not a workstation"
  [[ "${REHEARSAL_DISPOSABLE_HOST:-}" == "yes" ]] || die "refusing to run: set REHEARSAL_DISPOSABLE_HOST=yes to confirm this host is a disposable VPS that may be wiped"
  [[ -z "${DOCKER_HOST:-}" || "$DOCKER_HOST" == unix://* ]] || die "DOCKER_HOST=$DOCKER_HOST is remote; run this on the VPS itself"
  init_evidence
  record PASS "host is Linux and confirmed disposable" "$(uname -sr)"

  local t missing=""
  for t in docker curl python3 git tar sed grep awk ss sha256sum; do command -v "$t" >/dev/null || missing="$missing $t"; done
  [[ -z "$missing" ]] || die "missing tools:$missing"
  docker info >/dev/null 2>&1 || die "cannot talk to the Docker daemon (is this user in the docker group?)"
  [[ "$(docker context show 2>/dev/null || echo default)" == "default" ]] || die "Docker context is not 'default': refusing to act on a remote engine"
  docker buildx imagetools --help >/dev/null 2>&1 || die "docker buildx is required for digest verification (install docker-buildx-plugin)"

  local cv; cv="$(docker compose version --short 2>/dev/null | sed 's/^v//')" || die "Docker Compose v2 is required"
  if [[ "$(printf '%s\n2.24.0\n' "$cv" | sort -V | head -n 1)" != "2.24.0" ]]; then die "Compose $cv is older than 2.24 (the repository's override files need it)"; fi
  record PASS "docker and compose versions" "docker $(docker version -f '{{.Server.Version}}'), compose $cv"

  local mem_mb disk_gb
  mem_mb="$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo)"
  disk_gb="$(df -BG --output=avail / | tail -n 1 | tr -dc '0-9')"
  if ((mem_mb >= 3500)); then record PASS "memory (4 GB class)" "${mem_mb} MB"; else record FAIL "memory (4 GB class)" "${mem_mb} MB, need about 4096"; fi
  if ((disk_gb >= 25)); then record PASS "free disk" "${disk_gb} GB on /"; else record FAIL "free disk" "${disk_gb} GB on /, need 25+"; fi

  local project own foreign
  project=""
  [[ -f "$TARGET_DIR/docker-compose.yml" ]] && project="$(dc config 2>/dev/null | sed -n 's/^name: //p' | head -n 1 || true)"
  own="${project:-$(basename "$TARGET_DIR" | tr 'A-Z' 'a-z')}"
  foreign="$(docker ps --format '{{.Label "com.docker.compose.project"}}|{{.Names}}' | awk -F'|' -v a="$own" -v b="$RESTORE_PROJECT" '$1 != a && $1 != b {print $2}' | tr '\n' ' ')"
  if [[ -n "$foreign" && "${REHEARSAL_ALLOW_FOREIGN_CONTAINERS:-}" != "yes" ]]; then
    die "running containers outside this rehearsal (this does not look like a disposable host): $foreign"
  fi
  record PASS "no foreign containers" "${foreign:-none}"
  finish
}

# ------------------------------------------------------------------------------------------------- checkout

cmd_checkout() {
  init_evidence
  if [[ ! -d "$TARGET_DIR/.git" ]]; then
    [[ ! -e "$TARGET_DIR" ]] || die "$TARGET_DIR exists and is not a git checkout"
    git clone "$REPO_URL" "$TARGET_DIR" >&2
  fi
  git -C "$TARGET_DIR" fetch origin tag "$TAG" --quiet >&2
  if [[ "$(git -C "$TARGET_DIR" rev-parse HEAD)" != "$(git -C "$TARGET_DIR" rev-parse "$TAG^{commit}")" ]]; then
    git -C "$TARGET_DIR" checkout --quiet "$TAG" >&2
  fi
  local head; head="$(git -C "$TARGET_DIR" rev-parse HEAD)"
  echo "$head" >"$EVD/commit.txt"
  if [[ "$head" == "$EXPECTED_COMMIT" ]]; then record PASS "checkout is the release commit" "$TAG = $head"
  else record FAIL "checkout is the release commit" "$TAG resolves to $head, expected $EXPECTED_COMMIT"; fi
  finish
}

# -------------------------------------------------------------------------------------------------- digests

fetch_expected_digests() {
  local out="$EVD/expected-digests.txt" body="$EVD/release-body.md" n d
  : >"$out"
  if [[ -n "${REHEARSAL_DIGESTS_FILE:-}" ]]; then
    cp -- "$REHEARSAL_DIGESTS_FILE" "$out"
  else
    curl -fsS --max-time 30 -H 'Accept: application/vnd.github+json' "$RELEASE_API" \
      | python3 -I -c 'import json,sys; sys.stdout.write(json.load(sys.stdin).get("body") or "")' >"$body" \
      || die "could not read the release notes from $RELEASE_API (pass REHEARSAL_DIGESTS_FILE instead)"
    for n in "${IMAGES[@]}"; do
      d="$(grep -o "opengtm-${n}:${TAG}\`[^|]*|[^|]*sha256:[0-9a-f]\{64\}" "$body" | grep -o 'sha256:[0-9a-f]\{64\}' | head -n 1 || true)"
      [[ -n "$d" ]] || die "no digest for opengtm-$n:$TAG in the release notes ($body)"
      echo "$n $d" >>"$out"
    done
  fi
  for n in "${IMAGES[@]}"; do
    grep -Eq "^$n sha256:[0-9a-f]{64}\$" "$out" || die "$out has no valid line for $n"
  done
}

expected_digest() { awk -v n="$1" '$1 == n {print $2}' "$EVD/expected-digests.txt"; }

verify_remote_digest() { # verify_remote_digest <name>: GHCR serves the digest the release notes list, for both platforms
  local n="$1" ref="$REGISTRY/opengtm-$n:$TAG" want got raw
  want="$(expected_digest "$n")"
  got="$(docker buildx imagetools inspect "$ref" --format '{{.Manifest.Digest}}')" || return 1
  raw="$(docker buildx imagetools inspect "$ref")" || return 1
  printf '%s\n' "$raw" >"$EVD/imagetools-$n.txt"
  [[ "$got" == "$want" ]] || { echo "$ref is $got, release notes say $want"; return 1; }
  grep -q 'linux/amd64' <<<"$raw" || { echo "$ref has no linux/amd64 manifest"; return 1; }
  echo "$got"
}

cmd_digests() {
  init_evidence
  fetch_expected_digests
  local n
  for n in "${IMAGES[@]}"; do check "GHCR digest of opengtm-$n:$TAG matches the release notes" verify_remote_digest "$n"; done
  finish
}

# ------------------------------------------------------------------------------------------------ configure

cmd_configure() {
  init_evidence
  [[ -f "$TARGET_DIR/docker-compose.yml" ]] || die "no checkout at $TARGET_DIR (run: $0 checkout)"
  [[ -s "$EVD/expected-digests.txt" ]] || die "no digests recorded yet (run: $0 digests)"
  if [[ ! -f "$TARGET_DIR/.env" ]]; then
    "$TARGET_DIR/scripts/install.sh" --no-start --dir "$TARGET_DIR" >&2
  fi
  cp -- "$SCRIPT_DIR/docker-compose.ghcr.yml" "$TARGET_DIR/docker-compose.staging.yml"
  local env_file="$TARGET_DIR/.env" n up
  sed -i '/^# >>> opengtm staging rehearsal/,/^# <<< opengtm staging rehearsal/d' "$env_file"
  {
    echo '# >>> opengtm staging rehearsal (managed by scripts/staging/rehearse.sh) >>>'
    echo 'COMPOSE_FILE=docker-compose.yml:docker-compose.staging.yml'
    for n in "${IMAGES[@]}"; do
      up="$(printf '%s' "$n" | tr 'a-z' 'A-Z')"
      echo "OPENGTM_${up}_IMAGE=$REGISTRY/opengtm-$n:$TAG@$(expected_digest "$n")"
    done
    echo "APP_ENV=${REHEARSAL_APP_ENV:-production}"
    echo 'PORT=127.0.0.1:3000'
    echo 'CORS_ORIGINS=http://localhost:3000,http://127.0.0.1:3000'
    echo '# <<< opengtm staging rehearsal <<<'
  } >>"$env_file"
  chmod 600 "$env_file"
  check "docker compose config accepts the pinned stack" configured_stack
  finish
}

configured_stack() {
  local cfg; cfg="$(dc --profile mcp --profile demo config --images)" || return 1
  echo "$cfg" | grep -c "@sha256:" | sed 's/$/ digest-pinned image references/'
  ! echo "$cfg" | grep -q ':local' || { echo "a service still uses a locally built image:"; echo "$cfg" | grep ':local'; return 1; }
}

# ------------------------------------------------------------------------------------------------------- up

cmd_up() {
  init_evidence
  dc --profile mcp --profile demo pull --quiet >&2 || die "image pull failed"
  dc up -d --no-build >&2 || die "docker compose up failed"
  local n want got
  for n in "${IMAGES[@]}"; do
    want="$(expected_digest "$n")"
    got="$(docker image inspect "$REGISTRY/opengtm-$n:$TAG" --format '{{json .RepoDigests}}' 2>/dev/null || true)"
    if [[ "$got" == *"$want"* ]]; then record PASS "pulled opengtm-$n carries the release digest" "$want"
    else record FAIL "pulled opengtm-$n carries the release digest" "RepoDigests=$got want=$want"; fi
  done
  finish
}

# ----------------------------------------------------------------------------------------------- health

svc_state() { # svc_state <service>: "<status> <health>" of its first container
  local id; id="$(dc ps -a -q "$1" | head -n 1)"
  [[ -n "$id" ]] || { echo "absent"; return 0; }
  docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}} {{.State.ExitCode}}' "$id"
}

wait_healthy() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) s bad
  while ((SECONDS < deadline)); do
    bad=""
    s="$(svc_state migrate)"; [[ "$s" == "exited - 0" ]] || bad="migrate($s)"
    for svc in postgres redis api-go worker-go scheduler-go browser nginx; do
      s="$(svc_state "$svc")"
      case "$s" in "running healthy "* | "running - "*) ;; *) bad="$bad $svc($s)" ;; esac
    done
    [[ -z "$bad" ]] && { echo "migrate exited 0; postgres redis api-go worker-go scheduler-go browser nginx running and not unhealthy"; return 0; }
    sleep 5
  done
  echo "not healthy after ${HEALTH_TIMEOUT}s:$bad"
  return 1
}

http_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$@"; }

check_healthz() {
  local body code
  code="$(http_code "$BASE_URL/healthz")"
  [[ "$code" == "200" ]] || { echo "GET $BASE_URL/healthz -> $code"; return 1; }
  body="$(curl -s --max-time 10 "$BASE_URL/healthz")"
  echo "GET /healthz -> 200 $body"
}

check_version() {
  local v; v="$(curl -s --max-time 10 "$API_URL/health" | jget version)" || return 1
  [[ "$v" == "${TAG#v}" ]] || { echo "GET /health reports version '$v', expected '${TAG#v}'"; return 1; }
  echo "API reports version $v"
}

check_exposure() { # nothing but nginx's 127.0.0.1 listener and the loopback diagnostics may listen on the stack's ports
  local bad
  bad="$(ss -H -ltn | awk '{print $4}' | grep -E ':(3000|5432|6379|8001|8090|15432)$' | grep -vE '^(127\.0\.0\.1|\[::1\]):' || true)"
  [[ -z "$bad" ]] || { echo "listening on a non-loopback address: $bad"; return 1; }
  ss -H -ltn | awk '{print $4}' | grep -E ':(3000|5432|6379|8001)$' | tr '\n' ' ' || true
  echo "(all loopback). Also check from OUTSIDE with the runbook's nc commands"
}

check_ui_shell() {
  local html; html="$(curl -s --max-time 15 "$BASE_URL/")" || return 1
  grep -qi '<div id="root"\|<html' <<<"$html" || { echo "GET / did not return the HTML shell"; return 1; }
  local asset; asset="$(grep -o '/assets/[^"]*\.js' <<<"$html" | head -n 1)"
  [[ -n "$asset" ]] || { echo "no /assets/*.js referenced by the shell"; return 1; }
  [[ "$(http_code "$BASE_URL$asset")" == "200" ]] || { echo "GET $asset is not 200"; return 1; }
  echo "shell served, $asset -> 200"
}

cmd_health() {
  init_evidence
  check "all services up, migrate exited 0" wait_healthy
  check "/healthz through nginx" check_healthz
  check "API version equals the tag" check_version
  check "UI shell and bundle served" check_ui_shell
  check "no public database, Redis or diagnostic ports" check_exposure
  finish
}

# ----------------------------------------------------------------------------------------------- setup

ADMIN_ENV="$STATE_DIR/admin.env"

setup_token() { dc logs --no-color api-go 2>&1 | grep -o '"setup_token":"[^"]*"' | head -n 1 | sed 's/.*"setup_token":"\([^"]*\)"/\1/'; }

first_run_setup() {
  local status required need_tok tok body code
  status="$(curl -s --max-time 10 "$BASE_URL/auth/setup/status")" || return 1
  required="$(echo "$status" | jget setup_required)" || return 1
  if [[ "$required" != "True" ]]; then echo "setup already closed ($status); keeping the saved admin"; return 0; fi
  need_tok="$(echo "$status" | jget token_required)"
  tok="$(setup_token)"
  if [[ "$need_tok" == "True" && -z "$tok" ]]; then echo "setup needs a token but none is in the api-go log"; return 1; fi
  mkdir -p "$STATE_DIR"
  ADMIN_USER="rehearsal-admin"
  ADMIN_PASSWORD="$(openssl rand -hex 16 2>/dev/null || od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  body="$(printf '{"username":"%s","password":"%s","workspace_name":"Main","setup_token":"%s"}' "$ADMIN_USER" "$ADMIN_PASSWORD" "$tok")"
  (umask 077; printf 'ADMIN_USER=%s\nADMIN_PASSWORD=%s\n' "$ADMIN_USER" "$ADMIN_PASSWORD" >"$ADMIN_ENV")
  code="$(curl -s -o "$EVD/setup-response.json" -w '%{http_code}' --max-time 30 -H 'Content-Type: application/json' -d "$body" "$BASE_URL/auth/setup")"
  [[ "$code" == "200" ]] || { echo "POST /auth/setup -> $code: $(head -c 300 "$EVD/setup-response.json")"; return 1; }
  rm -f "$EVD/setup-response.json"   # may echo a token
  [[ "$(curl -s --max-time 10 "$BASE_URL/auth/setup/status" | jget setup_required)" == "False" ]] || { echo "status still reports setup_required"; return 1; }
  echo "POST /auth/setup -> 200 with the one-time token from the api-go log; setup now closed (admin saved to $ADMIN_ENV, mode 600)"
}

TOKEN=""
login() {
  [[ -f "$ADMIN_ENV" ]] || { echo "no saved admin ($ADMIN_ENV): run setup first"; return 1; }
  # shellcheck disable=SC1090
  . "$ADMIN_ENV"
  local resp
  resp="$(curl -s --max-time 30 --data-urlencode "username=$ADMIN_USER" --data-urlencode "password=$ADMIN_PASSWORD" "$BASE_URL/auth/token")" || return 1
  TOKEN="$(echo "$resp" | jget access_token)" || { echo "login failed: $(echo "$resp" | head -c 200)"; return 1; }
}

check_login() {
  login || return 1
  local me; me="$(curl -s --max-time 10 -H "Authorization: Bearer $TOKEN" "$BASE_URL/auth/me")" || return 1
  echo "GET /auth/me -> $(echo "$me" | head -c 200)"
}

api() { curl -s --max-time 30 -H "Authorization: Bearer $TOKEN" "$@"; }

cmd_setup() {
  init_evidence
  check "first-admin setup with the logged one-time token" first_run_setup
  check "login and /auth/me" check_login
  finish
}

# -------------------------------------------------------------------------------------------------- seed

check_seed() {
  login || return 1
  dc --profile demo run --rm --no-deps seed-go >&2 || { echo "seed-go failed"; return 1; }
  local list wb
  list="$(api "$BASE_URL/api/workbooks/")" || return 1
  grep -q 'demo-zero-key-firstrun' <<<"$list" || { echo "demo workbook is not listed"; return 1; }
  wb="$(api "$BASE_URL/api/workbooks/demo-zero-key-firstrun")" || return 1
  echo "demo workbook read back ($(printf '%s' "$wb" | wc -c) bytes); seeded without starting its enrichment run"
}

cmd_seed() { init_evidence; check "seed the zero-key demo workbook and read it back" check_seed; finish; }

# ------------------------------------------------------------------------------------------------- smoke

smoke_auth_refusals() {
  local a b c probe
  a="$(http_code "$BASE_URL/auth/me")"
  b="$(http_code -H 'Authorization: Bearer forged.token.value' "$BASE_URL/auth/me")"
  # A throwaway password for the second-setup attempt, which must be refused (409); made per run so
  # no credential-shaped literal lives in the repository.
  probe="probe-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
  c="$(http_code -H 'Content-Type: application/json' \
    -d "{\"username\":\"second-admin\",\"password\":\"$probe\",\"setup_token\":\"x\"}" "$BASE_URL/auth/setup")"
  [[ "$a" == "401" && "$b" == "401" && "$c" == "409" ]] || { echo "no token -> $a (want 401), forged -> $b (want 401), second /auth/setup -> $c (want 409)"; return 1; }
  echo "no token 401, forged token 401, second /auth/setup 409"
}

smoke_rest() {
  login || return 1
  local code
  code="$(api -o /dev/null -w '%{http_code}' "$BASE_URL/api/workspaces")"
  [[ "$code" == "200" ]] || { echo "GET /api/workspaces -> $code"; return 1; }
  code="$(api -o /dev/null -w '%{http_code}' "$BASE_URL/api/workbooks/")"
  [[ "$code" == "200" ]] || { echo "GET /api/workbooks/ -> $code"; return 1; }
  echo "GET /api/workspaces and /api/workbooks/ -> 200 with the admin token"
}

smoke_sse() {
  login || return 1
  local ticket hdr="$EVD/sse.headers" body="$EVD/sse.body" code
  ticket="$(api -X POST -H 'Content-Type: application/json' -d '{}' "$BASE_URL/api/events/ticket" | jget ticket)" || return 1
  curl -s -N --max-time 8 -D "$hdr" -o "$body" "$BASE_URL/api/events?ticket=$ticket" >/dev/null 2>&1 || true
  grep -qi '^content-type: *text/event-stream' "$hdr" || { echo "no text/event-stream: $(head -n 3 "$hdr")"; return 1; }
  code="$(http_code --max-time 5 "$BASE_URL/api/events?ticket=$ticket")"
  [[ "$code" == "401" || "$code" == "403" ]] || { echo "a used ticket was accepted again ($code)"; return 1; }
  echo "text/event-stream through nginx, $(wc -c <"$body") bytes in 8 s; the ticket is single-use ($code)"
}

smoke_mcp_token() {
  login || return 1
  local code
  code="$(api -o "$EVD/mcp-token.json" -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
    -d '{"name":"staging-smoke","capabilities":["leads:read"]}' "$BASE_URL/api/mcp/tokens")"
  rm -f "$EVD/mcp-token.json"   # holds the one-time token
  [[ "$code" == "200" || "$code" == "201" ]] || { echo "POST /api/mcp/tokens -> $code"; return 1; }
  echo "read-only MCP workspace token created ($code); stdio and SSE MCP calls run in the fixtures step"
}

cmd_smoke() {
  init_evidence
  check "authentication refusals" smoke_auth_refusals
  check "REST reads with the admin token" smoke_rest
  check "SSE ticket and stream" smoke_sse
  check "MCP read-only workspace token" smoke_mcp_token
  finish
}

# ---------------------------------------------------------------------------------------------- fixtures

retag_published_images() {
  local n
  for n in api worker scheduler migrate mcp; do docker tag "$REGISTRY/opengtm-$n:$TAG" "opengtm-rehearsal-$n-go:local" || return 1; done
  docker tag "$REGISTRY/opengtm-browser:$TAG" opengtm-rehearsal-browser:local || return 1
  # providersim (the deterministic provider simulator) is not a published image: build it from the checkout.
  docker build -q -f "$TARGET_DIR/apps/backend-go/Dockerfile.providersim" -t opengtm-rehearsal-providersim:local "$TARGET_DIR/apps/backend-go" >/dev/null || return 1
  echo "published images retagged as opengtm-rehearsal-*:local (providersim built from source)"
}

run_fixture_smoke() {
  local log="$EVD/rehearse-smoke.log"
  (cd -- "$TARGET_DIR" && REHEARSAL_NO_BUILD=1 REHEARSAL_TMPDIR="${REHEARSAL_TMPDIR:-$HOME/.cache}" scripts/release/rehearse-smoke.sh) >"$log" 2>&1 \
    || { echo "scripts/release/rehearse-smoke.sh failed; tail of $log:"; tail -n 25 "$log"; return 1; }
  tail -n 3 "$log" | tr '\n' ' '
}

cmd_fixtures() {
  init_evidence
  mkdir -p "$HOME/.cache"
  check "published images retagged for the repository's rehearsal scripts" retag_published_images
  check "fixture smoke (auth, REST, import, enrichment, SSE, isolation, audiences, destinations, outreach, MCP) on the published images" run_fixture_smoke
  finish
}

# ---------------------------------------------------------------------------------------------- backup

do_backup() {
  local ts dir dump
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  dir="$STATE_DIR/backups"
  mkdir -p "$dir"; chmod 700 "$dir"
  dump="$dir/opengtm-$ts.dump"
  dc stop api-go worker-go scheduler-go >&2 || return 1
  dc --profile mcp stop mcp >&2 2>&1 || true
  counts - >"$EVD/counts.source" || return 1
  [[ "$(wc -l <"$EVD/counts.source")" -ge 50 ]] || { echo "unexpectedly few tables counted"; return 1; }
  dc exec -T postgres pg_dump -U "$(pg_user)" -d "$(pg_db)" -Fc >"$dump" || return 1
  dc exec -T postgres pg_restore --list <"$dump" >"$EVD/backup-toc.txt" || return 1
  grep -q 'TABLE DATA public users' "$EVD/backup-toc.txt" || { echo "the archive lists no data for public.users"; return 1; }
  cp -- "$TARGET_DIR/.env" "$dir/opengtm-$ts.env.bak"; chmod 600 "$dir/opengtm-$ts.env.bak"
  if [[ -d "$TARGET_DIR/data" ]]; then
    tar -C "$TARGET_DIR" -czf "$dir/opengtm-$ts-data.tar.gz" data || return 1
  fi
  (cd "$dir" && sha256sum "opengtm-$ts".* "opengtm-$ts-data.tar.gz" 2>/dev/null) >"$EVD/backup-sha256.txt" || true
  dc start api-go worker-go scheduler-go >&2 || return 1
  echo "$(basename "$dump"): $(du -h "$dump" | cut -f1), $(wc -l <"$EVD/counts.source") tables counted; writers restarted; sha256 in backup-sha256.txt"
}

cmd_backup() { init_evidence; check "backup: row counts, pg_dump -Fc, data directory, .env copy" do_backup; finish; }

# --------------------------------------------------------------------------------------------- restore

restore_side_by_side() {
  local dump; dump="$(latest_backup)"
  [[ -n "$dump" ]] || { echo "no dump in $STATE_DIR/backups (run backup first)"; return 1; }
  [[ -s "$EVD/counts.source" ]] || { echo "no source row counts in $EVD (run backup in this evidence run)"; return 1; }
  export POSTGRES_PORT="$RESTORE_PG_PORT" LEAD_NET_SUBNET="$RESTORE_SUBNET"
  dcp "$RESTORE_PROJECT" down -v --remove-orphans >/dev/null 2>&1 || true   # idempotent: start from nothing
  dcp "$RESTORE_PROJECT" up -d --no-build postgres >&2 || return 1
  wait_postgres "$RESTORE_PROJECT" || { echo "restore postgres did not become ready"; return 1; }
  [[ "$(psql_in "$RESTORE_PROJECT" "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")" == "0" ]] \
    || { echo "the fresh database is not empty"; return 1; }
  create_roles "$RESTORE_PROJECT" || return 1
  dcp "$RESTORE_PROJECT" exec -T postgres pg_restore -U "$(pg_user)" -d "$(pg_db)" --exit-on-error <"$dump" || { echo "pg_restore failed"; return 1; }
  counts "$RESTORE_PROJECT" >"$EVD/counts.restored"
  diff -u "$EVD/counts.source" "$EVD/counts.restored" >"$EVD/counts.diff" || { echo "row counts differ (see counts.diff)"; head -n 20 "$EVD/counts.diff"; return 1; }
  echo "all $(wc -l <"$EVD/counts.restored") tables have identical row counts in the restored database (no application service started)"
}

restore_migrate_noop() {
  export POSTGRES_PORT="$RESTORE_PG_PORT" LEAD_NET_SUBNET="$RESTORE_SUBNET"
  dcp "$RESTORE_PROJECT" run --rm --no-deps migrate >"$EVD/migrate-on-restored.log" 2>&1 || { echo "migrate failed on the restored database"; tail -n 10 "$EVD/migrate-on-restored.log"; return 1; }
  counts "$RESTORE_PROJECT" >"$EVD/counts.restored-after-migrate"
  diff -u "$EVD/counts.source" "$EVD/counts.restored-after-migrate" >/dev/null || { echo "migrate changed row counts on the restored database"; return 1; }
  echo "opengtm-migrate is a no-op on the restored database (row counts unchanged)"
}

restore_cleanup() {
  export POSTGRES_PORT="$RESTORE_PG_PORT" LEAD_NET_SUBNET="$RESTORE_SUBNET"
  dcp "$RESTORE_PROJECT" down -v --remove-orphans >&2 || return 1
  echo "restore project $RESTORE_PROJECT removed with its volume"
}

cmd_restore() {
  init_evidence
  check "restore into an empty database, row counts identical" restore_side_by_side
  check "migrate against the restored database changes nothing" restore_migrate_noop
  check "restore project torn down" restore_cleanup
  finish
}

restore_in_place() {
  local dump; dump="$(latest_backup)"
  [[ -n "$dump" && -s "$EVD/counts.source" ]] || { echo "need a dump and counts.source from this evidence run (run backup)"; return 1; }
  dc --profile mcp --profile demo down -v --remove-orphans >&2 || return 1
  dc up -d --no-build postgres redis >&2 || return 1
  wait_postgres - || { echo "postgres did not become ready"; return 1; }
  create_roles - || return 1
  dc exec -T postgres pg_restore -U "$(pg_user)" -d "$(pg_db)" --exit-on-error <"$dump" || return 1
  counts - >"$EVD/counts.inplace"
  diff -u "$EVD/counts.source" "$EVD/counts.inplace" >"$EVD/counts-inplace.diff" || { echo "row counts differ after the in-place restore"; return 1; }
  dc up -d --no-build >&2 || return 1
  wait_healthy || return 1
  echo "in-place restore: all $(wc -l <"$EVD/counts.inplace") tables identical before the application started; stack healthy again"
}

cmd_restore_inplace() {
  init_evidence
  require_confirm_destroy
  check "documented recovery: destroy volumes, restore the dump, start the pinned images" restore_in_place
  check "after restore: /healthz" check_healthz
  check "after restore: the old admin password still logs in" check_login
  check "after restore: the demo workbook reads back" restore_workbook_readback
  finish
}

restore_workbook_readback() {
  login || return 1
  api "$BASE_URL/api/workbooks/" | grep -q 'demo-zero-key-firstrun' || { echo "demo workbook missing after restore"; return 1; }
  echo "demo workbook listed after restore"
}

# ------------------------------------------------------------------------------------------------ evidence

cmd_evidence() {
  init_evidence
  local out="$EVD/host"; mkdir -p "$out" "$EVD/logs"
  { uname -a; cat /etc/os-release; nproc; free -m; df -h; date -u; } >"$out/host.txt" 2>&1 || true
  { docker version; docker compose version; docker buildx version; } >"$out/docker-versions.txt" 2>&1 || true
  ss -ltnp >"$out/listening-sockets.txt" 2>&1 || true
  (command -v ufw >/dev/null && ufw status verbose || echo "ufw not installed or not readable without root") >"$out/ufw-status.txt" 2>&1 || true
  docker image ls --digests >"$out/docker-images.txt" 2>&1 || true
  if [[ -f "$TARGET_DIR/docker-compose.yml" ]]; then
    git -C "$TARGET_DIR" describe --tags --always >"$out/git-describe.txt" 2>&1 || true
    git -C "$TARGET_DIR" rev-parse HEAD >"$out/git-head.txt" 2>&1 || true
    dc ps -a >"$out/compose-ps.txt" 2>&1 || true
    dc --profile mcp --profile demo config --images >"$out/compose-images.txt" 2>&1 || true
    local svc
    for svc in postgres redis migrate api-go worker-go scheduler-go browser nginx; do
      dc logs --no-color --timestamps --tail 2000 "$svc" 2>&1 \
        | sed 's/"setup_token":"[^"]*"/"setup_token":"<redacted>"/' >"$EVD/logs/$svc.log" || true
    done
    # .env: non-secret settings verbatim, every other key name with its value removed
    grep -E '^(COMPOSE_FILE|APP_ENV|PORT|CORS_ORIGINS|LEAD_NET_SUBNET|OPENGTM_[A-Z]+_IMAGE)=' "$TARGET_DIR/.env" >"$out/env-settings.txt" || true
    grep -Ev '^(#|$)' "$TARGET_DIR/.env" | sed 's/=.*/=<redacted>/' >"$out/env-keys.txt" || true
  fi
  cp -- "$SCRIPT_DIR/rehearse.sh" "$out/rehearse.sh.copy" 2>/dev/null || true
  {
    echo "# Rehearsal results ($(date -u +%FT%TZ))"
    echo
    echo "| time | status | check | detail |"
    echo "| --- | --- | --- | --- |"
    awk -F'\t' '{printf "| %s | %s | %s | %s |\n", $1, $2, $3, $4}' "$EVD/results.tsv"
  } >"$EVD/SUMMARY.md"
  log "evidence collected in $EVD (secrets and dumps stay in $STATE_DIR, outside the evidence directory)"
  finish
}

# ----------------------------------------------------------------------------------------------- teardown

cmd_teardown() {
  init_evidence
  require_confirm_destroy
  dcp "$RESTORE_PROJECT" down -v --remove-orphans >/dev/null 2>&1 || true
  dc --profile mcp --profile demo --profile bench down -v --remove-orphans >&2 || true
  log "stack and volumes removed. Now destroy the VPS at the provider and revoke tokens (runbook, Teardown)"
}

# ---------------------------------------------------------------------------------------------------- main

cmd_all() {
  cmd_preflight
  cmd_checkout
  cmd_digests
  cmd_configure
  cmd_up
  cmd_health
  cmd_setup
  cmd_seed
  cmd_smoke
  if [[ "${REHEARSAL_RUN_FIXTURES:-1}" != "0" ]]; then cmd_fixtures; fi
  cmd_backup
  cmd_restore
  cmd_evidence
}

main() {
  local cmd="${1:-}"
  case "$cmd" in
    all|preflight|checkout|digests|configure|up|health|setup|seed|smoke|fixtures|backup|restore|restore-inplace|evidence|teardown) ;;
    -h|--help|help|"") sed -n '2,44p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown command: $cmd (try --help)" >&2; exit 2 ;;
  esac
  # Every command except "help" is guarded: Linux and a confirmed disposable host.
  [[ "$(uname -s)" == "Linux" ]] || die "Linux only (this is $(uname -s))"
  [[ "${REHEARSAL_DISPOSABLE_HOST:-}" == "yes" ]] || die "refusing to run: set REHEARSAL_DISPOSABLE_HOST=yes to confirm this host is a disposable VPS that may be wiped"
  case "$cmd" in
    restore-inplace) cmd_restore_inplace ;;
    *) "cmd_${cmd//-/_}" ;;
  esac
}

main "$@"
