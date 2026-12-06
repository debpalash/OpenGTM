# v4.0.0 staging rehearsal runbook

A one-day rehearsal on a rented, disposable VPS that closes the open parts of
[#120](https://github.com/debpalash/OpenGTM/issues/120) which CI cannot: the published images from GHCR, run by
someone outside CI, on a real host. It is written so a person, or an AI agent with SSH, can follow it top to bottom in
about 3.5 hours of attended time. Record what you see in the
[evidence template](staging-rehearsal-evidence-template.md).

What this runbook does not claim: nothing here has been run yet. Each "Expected" block is what the repository's own
documentation or scripts say should happen, with its source; if the host disagrees, that is a finding to record, not
a step to skip.

## Ground rules

- **Fixtures and the zero-key demo only.** Put no real provider key, SMTP/IMAP credential, CRM token or customer data
  on this host. The demo workbook is seeded without starting its enrichment run (`SEED_START_RUN=0`), so the stack
  makes no provider calls. Live-provider validation is a separate, explicitly authorised exercise
  ([release-rehearsals.md, "Live-provider validation"](../operations/release-rehearsals.md#live-provider-validation))
  and is not part of this day.
- **The host is disposable.** `scripts/staging/rehearse.sh` refuses to run without `REHEARSAL_DISPOSABLE_HOST=yes`,
  on non-Linux, against a remote Docker context, or next to unrelated containers.
- **Tokens.** Use SSH keys generated for this host. Do not copy a GitHub token, cloud API token or registry login onto
  it: the published images are public. If you must, scope it read-only and revoke it in "Teardown".
- Everything is forward-only: the upgrade has no schema downgrade, and rollback means restoring a backup and running
  the previous images ([rollback procedure](../operations/release-rehearsals.md#roll-back-a-failed-upgrade)).

## Map to the #120 criteria

| Section | Closes (criterion of #120) |
| --- | --- |
| 4. Record the environment | Record candidate commit, deployment shape, runtime versions, image digests |
| 5. Verify image digests against GHCR | Image digests; "Publish ... images" (digests in the release notes match what GHCR serves) |
| 6. Fresh install from the published tags | Build and smoke-test the images (published amd64 images, with the browser service); fresh Compose install |
| 7. First-admin setup | Fresh Compose install and first-admin setup |
| 8. Live smoke and exposure check | Authentication, REST, SSE, MCP (live); no public database/Redis ports |
| 9. Fixture smoke on the published images | Smoke-test import, enrichment, auth, REST/SSE/MCP, audiences, destinations, outreach with fixtures |
| 10. Backup | Verify database and data-directory backups |
| 11. Restore into a fresh volume | Verify backups by restoring them |
| 12. In-place recovery drill | The documented recovery path on staging |
| 13. v3.0.0 baseline | Precondition of the upgrade criteria |
| 14. Drain, back up, upgrade | Documented Python upgrade: preconditions, worker drain, tenant/job backfill, secrets/ledger migration, startup schema checks |
| 15. Verify across the upgrade | Tenant isolation, queued-job recovery, cancellation, result persistence, internal accounting |
| 16. Roll back to v3.0.0 | The documented rollback path on staging (no schema downgrade assumed) |
| 17. Evidence and teardown | Completion evidence for #120 |

Not closable on this host, to be listed as open in the evidence: arm64 images started (needs an arm64 host), live
provider/CRM/SMTP/ad-platform validation, multi-host or failover claims (single host only,
[v4.0.0.md](v4.0.0.md#operational-limitations)).

## Time plan

| Block | Sections | Attended time |
| --- | --- | --- |
| Provision and harden the VPS | 1 to 3 | 20 min |
| Install, verify, smoke | 4 to 9 | 55 min (image pulls and the fixture run dominate) |
| Backup, restore, recovery drill | 10 to 12 | 25 min |
| v3.0.0 baseline, upgrade, verification | 13 to 15 | 80 min (the v3.0.0 image build on 2 vCPU is 10 to 20 min) |
| Rollback drill | 16 | 25 min |
| Evidence, teardown | 17 | 15 min |
| Total | | about 3 h 40 min |

## 1. VPS sizing

| Item | Value | Why |
| --- | --- | --- |
| OS | Ubuntu 24.04 LTS, amd64 | the supported published-image platform with CI evidence |
| CPU / RAM | 2 vCPU / 4 GB | the README asks for roughly 4 GB; the stack idles at about 400 MiB without a scrape, but Chromium (browser service, `mem_limit` 2g) and the v3.0.0 image build need headroom |
| Disk | 40 GB SSD | the six images are about 2.4 GB, v3.0.0 builds add several GB, plus dumps |
| Swap | 2 GB (below) | the v3.0.0 build and the fixture stack run while the main stack is up |
| Network | one public IPv4, SSH (22) only | everything else is reached through an SSH tunnel |
| Cost | about 5 USD for the day | rent by the hour; any provider that offers these specs works |

Pick a provider with an hourly billing option and a "destroy" button, create the server with an SSH key (no password
login), and note the server ID and creation time for the evidence.

## 2. Host setup (provider-neutral)

Run as a sudo-capable non-root user. Replace `ops` with your user.

```bash
sudo apt-get update && sudo apt-get -y upgrade
sudo apt-get -y install ca-certificates curl git python3 openssl ufw

# Swap for the image builds (skip if the provider already gives swap).
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile

# Docker Engine and the Compose v2 and buildx plugins, from Docker's apt repository.
# These lines follow https://docs.docker.com/engine/install/ubuntu/ (not part of this repository: re-check them there).
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update
sudo apt-get -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker "$USER"      # log out and back in, or: newgrp docker

# Firewall: SSH only.
sudo ufw default deny incoming && sudo ufw default allow outgoing
sudo ufw allow OpenSSH && sudo ufw --force enable
sudo ufw status verbose
```

Expected: `docker compose version` prints v2.24 or newer (the repository's override files need it, see
[release-rehearsals.md, "Running them"](../operations/release-rehearsals.md#running-them)); `docker buildx version`
prints a version; `ufw status` shows `22/tcp ALLOW IN` only.

**Docker bypasses ufw for published ports.** A `ports:` entry reaches the network even when ufw denies it. The
repository's Compose file therefore binds Postgres, Redis and the API diagnostics port to `127.0.0.1`, and the
rehearsal sets `PORT=127.0.0.1:3000` for nginx (the README's server recipe does the same). Do not publish any other
port. Section 8 checks this from the host and from your laptop.

## 3. Get the rehearsal tools

The tools checkout holds this runbook and `scripts/staging/`; it is separate from the deployment checkout at the
release tag, because the tag does not contain these files.

```bash
mkdir -p ~/rehearsal && cd ~/rehearsal
git clone https://github.com/debpalash/OpenGTM.git tools
git -C tools checkout main            # or the branch that carries scripts/staging/ until it is merged
bash -n tools/scripts/staging/rehearse.sh && echo syntax ok
export REHEARSAL_DISPOSABLE_HOST=yes  # you confirm this VPS may be wiped
alias reh='bash ~/rehearsal/tools/scripts/staging/rehearse.sh'
```

Run every `reh ...` command from `~/rehearsal`: the script writes `./rehearsal-evidence/<UTC timestamp>/`
(`latest` points at the current run) and keeps secrets and backups in `./rehearsal-evidence/.state/`, which is never
part of the evidence you share.

Evidence you collect by hand goes in `~/rehearsal/rehearsal-evidence/latest/manual/`; create it after the first
`reh` command of section 4 has created `latest`: `mkdir -p ~/rehearsal/rehearsal-evidence/latest/manual`.

## 4. Record the environment

Closes: record commit, deployment shape, runtime versions.

```bash
cd ~/rehearsal
reh preflight
```

Expected: `RESULT: PASS`, with PASS lines for Linux and the disposable confirmation, docker/compose versions, memory,
free disk and "no foreign containers". Pass criteria: no `FAIL` row in `results.tsv`.

```bash
reh checkout
```

Expected: `~/opengtm` cloned at tag `v4.0.0`; "checkout is the release commit" PASS because the tag resolves to
`e16360c98cc3b87bfe33f41e4515d671e999f818` (the commit the v4.0.0 tag was built from; it is `v4.0.0^{commit}` on
the remote). Pass criteria: PASS. Evidence: `commit.txt`, and the deployment shape paragraph of the evidence template
(single host, Docker Compose v2.24+, `docker-compose.yml` at the tag, behind a TLS reverse proxy: see
[v4.0.0.md, "Supported deployment"](v4.0.0.md#supported-deployment)).

## 5. Verify image digests against GHCR

Closes: image digests; "published images match the release notes" (the gap in the readiness table).

```bash
reh digests
```

What it does: reads the "Images" table of the [v4.0.0 release notes](https://github.com/debpalash/OpenGTM/releases/tag/v4.0.0)
through the GitHub API (or `REHEARSAL_DIGESTS_FILE`, lines `<api|worker|scheduler|migrate|mcp|browser> sha256:...`),
then runs `docker buildx imagetools inspect ghcr.io/debpalash/opengtm-<name>:v4.0.0 --format '{{.Manifest.Digest}}'`
for each of the six images, the same lookup the release workflow used to write the table, and requires a
`linux/amd64` manifest.

Expected: six PASS rows, `expected-digests.txt` and one `imagetools-<name>.txt` per image in the evidence directory.
Pass criteria: all six digests equal; any mismatch is a release blocker, stop and report it. Evidence: the two files
plus the release-notes URL and the time you read it.

Manual cross-check of one image (record the output): `docker buildx imagetools inspect ghcr.io/debpalash/opengtm-api:v4.0.0`.

## 6. Fresh install from the published tags

Closes: published amd64 images start and pass health checks, with the internal browser service; fresh Compose install.

```bash
reh configure
reh up
```

`configure` runs the repository's installer (`scripts/install.sh --no-start`, which generates the secrets in `.env`
and never creates an admin account), copies `scripts/staging/docker-compose.ghcr.yml` to
`~/opengtm/docker-compose.staging.yml`, and appends one managed block to `.env`: `COMPOSE_FILE`, the six
`OPENGTM_*_IMAGE=ghcr.io/debpalash/opengtm-<name>:v4.0.0@sha256:...` references, `APP_ENV=production`,
`PORT=127.0.0.1:3000` and `CORS_ORIGINS` for the SSH tunnel. If the browser UI misbehaves over plain HTTP in
production mode, record it, then `REHEARSAL_APP_ENV=local reh configure` to continue (the installer's own default)
and note the deviation. `up` pulls the pinned images, starts the stack with `docker compose up -d --no-build`
(nothing is built from source) and checks that each pulled image carries the release digest.

Expected: `configure` PASS ("docker compose config accepts the pinned stack", no `:local` image), `up` six PASS rows
"pulled opengtm-<name> carries the release digest". Services started: postgres, redis, migrate (one-shot), api-go,
worker-go, scheduler-go, browser, nginx (the list in [docker-compose.md](../go-port/runbooks/docker-compose.md)).
Pass criteria: no FAIL. Evidence: `compose-images.txt`, `docker-images.txt` (from section 17).

```bash
reh health
```

Expected rows, all PASS: "all services up, migrate exited 0", "/healthz through nginx" (HTTP 200),
"API version equals the tag" (`GET http://127.0.0.1:8001/health` reports `4.0.0`), "UI shell and bundle served",
"no public database, Redis or diagnostic ports". The same checks the CI install rehearsal makes
([release-rehearsals.md, `rehearse-install.sh`](../operations/release-rehearsals.md#rehearse-installsh)).
Pass criteria: no FAIL.

## 7. First-admin setup

Closes: first-admin setup.

```bash
reh setup
```

It reads `/auth/setup/status` (setup required, token required), takes the one-time setup token from the api-go log
(`docker compose logs api-go | grep -i 'setup token'`, as the README says; the log line carries `"setup_token":"..."`),
calls `POST /auth/setup` with a generated admin username, a generated password (12+ characters) and the token, checks
that setup is now closed, then logs in through `POST /auth/token` and calls `GET /auth/me`. The credentials go to
`rehearsal-evidence/.state/admin.env` (mode 600), not into evidence.

Expected: "first-admin setup ... " PASS, "login and /auth/me" PASS. Per
[docker-compose.md, "First run"](../go-port/runbooks/docker-compose.md#first-run), after setup `POST /auth/setup`
answers 409 (checked in section 8). Pass criteria: both PASS.

Also do it once by hand through the UI on your laptop (this is the experience a non-CI operator has): tunnel with
`ssh -L 3000:127.0.0.1:3000 ops@<vps>` and open `http://localhost:3000`. It must show the login page, not `/setup`.
Record a screenshot or a sentence in `manual/ui-login.txt`.

## 8. Live smoke and exposure check

Closes: authentication, REST, SSE, MCP on the published images (live stack); no public database/Redis ports.

```bash
reh seed
reh smoke
```

`seed` runs the compose `demo` profile (`docker compose --profile demo run --rm --no-deps seed-go`, from the
published scheduler image's `/opengtm-seed`) with `SEED_START_RUN=0`, then reads back
`GET /api/workbooks/demo-zero-key-firstrun`. `smoke` checks: no token and a forged token get 401 and a second
`/auth/setup` gets 409; REST reads with the admin token; `POST /api/events/ticket` then `GET /api/events?ticket=`
returns `text/event-stream` and the ticket is single-use; `POST /api/mcp/tokens` with `leads:read` succeeds.
Pass criteria: all PASS.

From **your laptop** (not the VPS), prove nothing but SSH is reachable:

```bash
for p in 22 3000 5432 6379 8001 8090; do nc -zv -w 3 <vps-ip> $p; done
```

Expected: only 22 succeeds. Save the output in `manual/external-port-scan.txt`.

## 9. Fixture smoke on the published images

Closes: fixture smoke of import, enrichment, authentication, REST/SSE/MCP, audiences, destinations, outreach.

```bash
reh fixtures
```

This retags the six published images (and `mcp`) as the `opengtm-rehearsal-*:local` names the repository's own
rehearsal scripts expect, builds the provider simulator (`Dockerfile.providersim`, not a published image) and runs
`scripts/release/rehearse-smoke.sh` with `REHEARSAL_NO_BUILD=1` from the `v4.0.0` checkout. That script is what CI runs;
here it runs against the images GHCR serves. It uses its own Compose project, random loopback ports and a
provider simulator, so nothing leaves the Compose network. What it covers is the table in
[release-rehearsals.md, `rehearse-smoke.sh`](../operations/release-rehearsals.md#rehearse-smokesh): auth, REST, CSV
import, a workbook enrichment run against the simulator, SSE, tenant isolation, an audience and a webhook
destination, outreach (nothing is sent), MCP over stdio and SSE, and the browser service health.

Expected tail (from the same document): per-step `PASS` lines then `RESULT: PASS`. The log is kept as
`rehearse-smoke.log` in the evidence directory. Pass criteria: `RESULT: PASS`. If it fails on memory, stop the main
stack first (`cd ~/opengtm && docker compose stop`), rerun, then `docker compose start`, and record that.

Live-provider validation stays out of scope: list it as open.

## 10. Backup

Closes: database and data-directory backups.

```bash
reh backup
```

It stops `api-go`, `worker-go` and `scheduler-go` (a consistent backup needs no writers), records the row count of
every table in `public`, runs `pg_dump -Fc` inside the postgres container, checks with `pg_restore --list` that the
archive holds data for `public.users`, copies `.env` (it holds `SECRET_KEY`: back it up apart from the dump), tars
`./data` if it exists, writes checksums, and restarts the writers. This is the procedure of
[release-rehearsals.md, "Back up"](../operations/release-rehearsals.md#back-up). The 4.0.0 Compose file mounts no
`data/` directory; the tar matters for the v3.0.0 SQLite stores in section 14.

Expected: one PASS; `counts.source` (about 90 or more `table=count` lines; the script requires at least 50),
`backup-toc.txt`, `backup-sha256.txt` in the evidence directory; the dump and `.env` copy under
`rehearsal-evidence/.state/backups/`. Pass criteria: PASS.

## 11. Restore into a fresh volume

Closes: backups verified by restoring them.

```bash
reh restore
```

It starts a second, empty Postgres in the Compose project `opengtm-restorecheck` (own volume, host port 15432,
subnet 172.29.253.0/24), creates the `yupcha_app` and `yupcha_runtime` roles the dump's grants name, runs
`pg_restore --exit-on-error`, and compares the row counts of every table with `counts.source` before any
application service exists. It then runs the `migrate` service against the restored database (it must change
nothing), and removes the project and its volume. Steps follow
[release-rehearsals.md, "Restore"](../operations/release-rehearsals.md#restore-same-host-or-a-new-one).

Expected: three PASS rows; `counts.diff` absent or empty. Pass criteria: identical counts (the script diffs them),
migrate a no-op. Record the restore wall time (`time reh restore`) in the evidence: a realistic-size timing is still
unmeasured, and this data set is tiny.

## 12. In-place recovery drill

Closes: the documented recovery path on staging.

```bash
REHEARSAL_CONFIRM_DESTROY=yes reh restore-inplace
```

It stops the stack and deletes **all** its volumes (`docker compose down -v`), starts an empty Postgres and Redis,
restores the dump, compares counts before any application starts, starts the pinned images, waits for health, and
checks `/healthz`, that the old admin password still logs in, and that the demo workbook still reads back. The
admin login proves the same `.env` (`SECRET_KEY`) is in use; with a different `SECRET_KEY` the database restores but
saved secrets do not decrypt ([release-rehearsals.md](../operations/release-rehearsals.md#rehearse-backup-restoresh)).

Expected: four PASS rows. Pass criteria: all PASS. Then take a fresh `reh backup` for the record, and tear the fresh
stack down so section 13 has the machine to itself:

```bash
cd ~/opengtm && docker compose down -v && cd ~/rehearsal
```

## 13. v3.0.0 baseline

Closes: precondition of the upgrade criteria. v3.0.0 is the only supported upgrade source. Use a **separate
directory**, so the Compose project and its volumes are the ones the upgrade reuses
([README, "Upgrade an existing Python installation"](../../README.md#upgrade-an-existing-python-installation)).

```bash
cd ~ && git clone https://github.com/debpalash/OpenGTM.git opengtm-v3 && cd opengtm-v3
git checkout v3.0.0 && git rev-parse HEAD              # expected 8d2947dc686dcae96048ecdc3485a80551aa24d8
./scripts/install.sh                                   # v3.0.0's installer: builds the Python images, 10 to 20 min
cat .opengtm-initial-credentials                       # URL=..., USERNAME=admin, PASSWORD=<generated>
docker compose ps
```

Expected: v3.0.0's installer writes `.env` and the one-time credentials file
(`git show v3.0.0:scripts/install.sh`) and starts the stack (`api`, `worker`, `scheduler`, `nginx`, `postgres`,
`redis`; the API also listens on `127.0.0.1:8000`). The v3 `.env` has no `INTERNAL_SERVICE_TOKEN` and no
`BROWSER_SERVICE_TOKEN`: that is what section 14 adds. Do not enable `PG_LEAD_STORE=false`: the default PostgreSQL
lead store is the supported path.

Create tenant data through the v3 API (the calls `scripts/release/v3-seed.py` makes). Run as one block; it needs
`python3` only for reading JSON.

```bash
cd ~/opengtm-v3
B=http://127.0.0.1:8000
PW=$(sed -n 's/^PASSWORD=//p' .opengtm-initial-credentials)
j() { python3 -I -c 'import json,sys; print(json.load(sys.stdin)[sys.argv[1]])' "$1"; }
TOK=$(curl -s --data-urlencode username=admin --data-urlencode "password=$PW" $B/auth/token | j access_token)
H=(-H "Authorization: Bearer $TOK" -H 'Content-Type: application/json')
MAIN=$(curl -s "${H[@]}" $B/api/workspaces | python3 -I -c 'import json,sys; print(next(w["id"] for w in json.load(sys.stdin)["workspaces"] if w["slug"]=="main"))')
ACME=$(curl -s "${H[@]}" -d '{"name":"Acme Rehearsal","description":"second workspace","icon":"A"}' $B/api/workspaces | j id)
ISO=$(curl -s "${H[@]}" -d '{"name":"Isolated Rehearsal","description":"third workspace","icon":"I"}' $B/api/workspaces | j id)
curl -s "${H[@]}" -d '{"workspace_id":"'"$MAIN"'"}' $B/api/workspaces/switch >/dev/null
curl -s "${H[@]}" -H "X-Workspace-Id: $ACME" -d '{"company":"Rehearsal Co","website":"https://rehearsal.example","email":"ceo@rehearsal.example"}' $B/api/lead
curl -s "${H[@]}" -H "X-Workspace-Id: $ISO"  -d '{"company":"Isolated Co","website":"https://isolated.example"}' $B/api/lead
curl -s "${H[@]}" -d '{"username":"member","password":"member-pass-123456"}' $B/admin/users   # a non-admin account
echo "MAIN=$MAIN ACME=$ACME ISO=$ISO" | tee ~/rehearsal/rehearsal-evidence/latest/manual/v3-ids.txt
```

Expected: each call returns JSON with an `id`. Add `member` to Acme only through the v3 UI (Settings, workspace
members) or note that the cross-workspace refusal check in section 15 then uses the admin only. (The rehearsal
script adds membership with v3's own manager code; there is no verified HTTP call for it in this runbook.)

Now queue work the upgrade must recover. Stop the worker **first** so the runs stay pending, queue two runs, and
note the job ids:

```bash
docker compose stop worker
COLS='[{"id":"company","name":"Company","type":"lead_field","lead_field":"company"},{"id":"website","name":"Website","type":"lead_field","lead_field":"website"},{"id":"calc_len","name":"Name length","type":"formula","formula":"len({company})"}]'
ROWS='{"rows":[{"company":"Rehearsal Co","website":"https://rehearsal.example"},{"company":"Queued Row Inc","website":"https://queued.example"}],"dedupe":false}'
for name in "Upgrade recovery" "Upgrade cancel"; do
  WB=$(curl -s "${H[@]}" -H "X-Workspace-Id: $ACME" -d "{\"name\":\"$name\",\"columns_config\":$COLS}" $B/api/workbooks/ | j id)
  curl -s "${H[@]}" -H "X-Workspace-Id: $ACME" -d "$ROWS" $B/api/workbooks/$WB/rows >/dev/null
  RUN=$(curl -s "${H[@]}" -H "X-Workspace-Id: $ACME" -d '{}' $B/api/workbooks/$WB/run)
  echo "$name workbook=$WB run=$RUN" | tee -a ~/rehearsal/rehearsal-evidence/latest/manual/v3-queued.txt
done
docker compose exec -T postgres psql -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" \
  -Atc "SELECT id, status, workspace_id FROM jobs ORDER BY id"
```

Expected: each run answers with a `job_id`; the two jobs are `pending`. Record the two workbook ids and job ids
(`manual/v3-queued.txt`). If the v3 API rejects a body shape, copy the working one from `scripts/release/v3-seed.py`
(lines 85 to 150), the source of these calls, and record the correction.

## 14. Drain, back up and upgrade (v3.0.0 to v4.0.0)

Closes: documented upgrade: preconditions, worker drain, tenant/job backfill, workspace metadata, secrets and
collection-ledger migration, startup schema checks. These are the README's four steps, run by hand because the
drain and the data are the point. Run from `~/opengtm-v3`. Log the terminal (`script -a ~/rehearsal/rehearsal-evidence/latest/manual/upgrade-terminal.log`).

**Step 1: stop intake, drain, back up (still on v3.0.0).**

```bash
cd ~/opengtm-v3
docker compose stop api scheduler
docker compose exec -T postgres psql -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" \
  -Atc "SELECT count(*) FROM jobs WHERE status = 'processing'"
```

Expected: `0`. To exercise the drain for real, start the worker for a moment with work in flight: `docker compose start
worker`, watch `SELECT id, status FROM jobs` until nothing is `processing`, and record the polling output. (The CI
rehearsal never runs a v3 worker, so this is the one place the drain itself is observed.) Whatever is still `pending`
afterwards is the queued work to recover; stop the worker again before continuing if you want both runs to stay
queued: `docker compose stop worker`.

```bash
docker compose exec -T postgres pg_dump -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" -Fc > opengtm-v3.0.0.dump
docker compose exec -T postgres pg_restore --list < opengtm-v3.0.0.dump | head      # must list tables
cp .env opengtm-v3.0.0.env && cp -a data opengtm-v3.0.0-data
docker compose exec -T postgres psql -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" -Atc \
  "SELECT 'jobs', count(*) FROM jobs UNION ALL SELECT 'users', count(*) FROM users UNION ALL SELECT 'workbooks', count(*) FROM workbooks UNION ALL SELECT 'leads', count(*) FROM leads" \
  | tee ~/rehearsal/rehearsal-evidence/latest/manual/v3-counts-before.txt
docker compose down                                                                  # keeps the volumes
ls data
sha256sum opengtm-v3.0.0.dump opengtm-v3.0.0.env | tee ~/rehearsal/rehearsal-evidence/latest/manual/v3-backup-sha256.txt
```

Expected: a non-empty dump whose `--list` shows tables; `data/` holds `workspaces.db`, `data.db`,
`chat_history.db` and no `leads.db`/`outreach.db`/`signals.db` rows (default install,
[release-rehearsals.md, "Known limits"](../operations/release-rehearsals.md#upgrade-from-v300)). Keep this dump and
`.env` copy for section 16; copy them off the VPS too if you want them after teardown (they hold only fixture data).

**Step 2: switch to v4.0.0 and add the two new secrets.**

```bash
git fetch origin tag v4.0.0 && git checkout v4.0.0
git rev-parse HEAD                                    # expected e16360c98cc3b87bfe33f41e4515d671e999f818
docker compose config >/dev/null; echo "exit=$?"      # BEFORE the secrets: expected to fail
printf 'INTERNAL_SERVICE_TOKEN=%s\nBROWSER_SERVICE_TOKEN=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" >> .env
docker compose config >/dev/null; echo "exit=$?"      # after: expected 0
```

Expected: the first `config` stops with a message naming `INTERNAL_SERVICE_TOKEN` (and `BROWSER_SERVICE_TOKEN`) as
required, the second succeeds ([rehearse-upgrade.sh step 2](../operations/release-rehearsals.md#rehearse-upgradesh)).
Then pin the published images for this directory (digests were verified in section 5; run from `~/rehearsal` so it
finds the same evidence run):

```bash
cd ~/rehearsal && REHEARSAL_DIR=~/opengtm-v3 reh configure && cd ~/opengtm-v3
```

`configure` leaves the existing `.env` (the v3 `SECRET_KEY` and passwords) untouched, adds only its managed block
(`COMPOSE_FILE`, image references, `APP_ENV`, `PORT`, `CORS_ORIGINS`) and validates it. The project name stays
`opengtm-v3`, so the v3 volumes are reused.

**Step 3: migrate the database, then copy the SQLite stores.**

```bash
docker compose up -d postgres
docker compose run --rm migrate
docker compose run --rm -v "$PWD/data:/v3data:ro" migrate import-v3 --data-dir /v3data --dry-run
docker compose run --rm -v "$PWD/data:/v3data:ro" migrate import-v3 --data-dir /v3data
docker compose run --rm -v "$PWD/data:/v3data:ro" migrate import-v3 --data-dir /v3data   # second run: idempotent
docker compose run --rm migrate status                # versions, read only
```

Expected ([migrations.md](../go-port/runbooks/migrations.md), [rehearse-upgrade.sh steps 4 and 5](../operations/release-rehearsals.md#rehearse-upgradesh)):
`migrate` bridges the v3.0.0 schema (Alembic head `3f4051627384`) in one transaction, adopts it and applies the Go
migrations; no job is left `processing`; the interrupted/queued jobs are `pending` for the Go worker with their
workspace restored; a pending job with no derivable workspace is failed with
`cutover: no workspace_id and no entity to derive it from`; the collection ledger marker is `postgres`. The dry run
writes nothing; the first real `import-v3` copies workspaces, members, workspace secrets, provider keys, chat
history, workbook functions and memories; the second inserts nothing. If `import-v3` stops naming
`leads.db`/`outreach.db`/`signals.db`, a v3 store fell back to SQLite: record it and see
[README](../../README.md#upgrade-an-existing-python-installation) (`--skip-unmigrated` only if you accept leaving
those rows behind). Pass criteria: every command exits 0; save all output (`manual/upgrade-terminal.log`).

Compare per-table counts with the v3 counts from step 1:

```bash
docker compose exec -T postgres psql -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" -Atc \
  "SELECT 'jobs', count(*) FROM jobs UNION ALL SELECT 'users', count(*) FROM users UNION ALL SELECT 'workbooks', count(*) FROM workbooks UNION ALL SELECT 'leads', count(*) FROM leads" \
  | diff - ~/rehearsal/rehearsal-evidence/latest/manual/v3-counts-before.txt && echo "no row lost"
```

Expected: no diff, or only `jobs` differing by a bridge-failed or added job; explain any difference in the evidence.

**Step 4: start the Go stack.** Do not start the worker yet if you want to cancel a queued run first (section 15).

```bash
docker compose up -d --no-build --remove-orphans api-go nginx postgres redis browser scheduler-go
docker compose run --rm --entrypoint /suppressnorm worker-go --dry-run
docker compose run --rm --entrypoint /suppressnorm worker-go
```

The README's step 4 is `docker compose up -d --build --remove-orphans` plus `suppressnorm`; the services are
listed here only to keep the worker down for the cancellation check, and `--no-build` replaces `--build` so the
published images run. Expected: v3 containers (`api`, `worker`, `seed`...) are removed as orphans; `api-go` is
healthy. Startup schema check: before step 3, you can show that the Go binaries refuse an un-migrated database
(`docker compose run --rm --no-deps api-go` exits non-zero with `goose_db_version is missing ... run opengtm-migrate`);
the CI rehearsal asserts that, and it is optional here because the order above already ran `migrate`.

## 15. Verify across the upgrade

Closes: tenant isolation, queued-job recovery, cancellation, result/evidence persistence, internal accounting.
Log in with the **v3** admin account and the **v3** password (from `.opengtm-initial-credentials`):

```bash
cd ~/opengtm-v3
B=http://127.0.0.1:8001   # the API's loopback diagnostics port; nginx on 127.0.0.1:3000 also works
j() { python3 -I -c 'import json,sys; print(json.load(sys.stdin)[sys.argv[1]])' "$1"; }
TOK=$(curl -s --data-urlencode username=admin --data-urlencode "password=$PW" $B/auth/token | j access_token)
A=(-H "Authorization: Bearer $TOK")
source <(tr ' ' '\n' < ~/rehearsal/rehearsal-evidence/latest/manual/v3-ids.txt)
```

(`PW`, `MAIN`, `ACME`, `ISO` are the values from section 13; re-export them if the shell was restarted.)

1. **Cancellation.** The worker is still down. Stop the "Upgrade cancel" run through the Go API and read its job:
   `curl -s "${A[@]}" -H "X-Workspace-Id: $ACME" -X POST -H 'Content-Type: application/json' -d '{}' $B/api/workbooks/<cancel-wb-id>/stop`,
   then `SELECT id, status, executor, workspace_id, error FROM jobs ORDER BY id` through the postgres container.
   Expected: HTTP 200, that job `cancelled`, the recovery job still `pending` (the call and result are those of
   [rehearse-upgrade.sh step 6](../operations/release-rehearsals.md#rehearse-upgradesh)).
2. **Queued-job recovery and result persistence.** `docker compose up -d --no-build worker-go`, then poll the jobs
   table until the recovery job is `completed` (the formula column `len({company})` needs no provider). Read the
   results back: `curl -s "${A[@]}" -H "X-Workspace-Id: $ACME" $B/api/workbooks/<recover-wb-id>`. Expected: the job
   completes on the Go worker (`executor` is `go`), the `calc_len` cells hold the lengths of the company names
   (12 and 14), the cancelled run stays `cancelled` with no results. Persistence: restart the stack
   (`docker compose restart api-go worker-go`) and read the same workbook again; the values are unchanged.
3. **Read-back of migrated tenant data** (step 8 of the CI upgrade rehearsal): `GET /api/workspaces` lists the three
   workspaces; `GET /api/leads` with `X-Workspace-Id: $ACME` shows `Rehearsal Co`, with `$ISO` shows `Isolated Co`,
   and neither lead appears in the other; log in through the UI with the v3 admin account (tunnel as in section 7).
4. **Internal accounting.** `GET /api/settings/llm-usage` with `X-Workspace-Id: $ACME` and with `$MAIN`. A fresh v3
   install has no LLM usage, so expect zero calls in both; to make this check non-trivial, run the optional insert
   from `scripts/release/v3-seed.py` into `llm_usage_daily` for Acme before the upgrade (step 13 omits it to keep the
   v3 side API-only) and expect those exact numbers for Acme and zero for Main afterwards. Record which you did.
5. **Tenant isolation, member.** If you added the `member` account to Acme only: log in as `member` with
   `member-pass-123456` and request `/api/leads`, `/api/workbooks/`, `/api/outreach/sequences`, `/api/settings/llm-usage`
   with `X-Workspace-Id: $ISO`. Expected: 403 or 404 for each, while the admin reads the same data.
6. **Tenant isolation in the database, as the runtime role** (the check of
   [rehearse-upgrade.sh step 10](../operations/release-rehearsals.md#rehearse-upgradesh)):

   ```bash
   RTPW=$(sed -n 's/^YUPCHA_RUNTIME_DB_PASSWORD=//p' .env | tail -n 1)
   for t in leads workbooks workbook_rows llm_usage_daily; do
     docker compose exec -T -e "PGPASSWORD=$RTPW" postgres psql -h 127.0.0.1 -U yupcha_runtime -d "${POSTGRES_DB:-yupcha}" -At \
       -c "SELECT '$t unscoped', count(*) FROM $t" \
       -c "SELECT set_config('app.workspace_id','$ACME',false)" -c "SELECT '$t foreign', count(*) FROM $t WHERE workspace_id IS DISTINCT FROM '$ACME'"
   done
   ```

   Expected: `unscoped` is 0 and `foreign` is 0 for each table. `jobs` has no row-level security by design (the queue
   is claimed across workspaces and scoped in code); say so in the evidence.

Pass criteria for the section: cancellation, recovery, persistence and isolation hold as stated; any deviation is
recorded with the command output. Evidence: the `manual/` files and the SQL output saved with `tee`.

## 16. Roll back to v3.0.0

Closes: the documented rollback path on staging. There is no schema downgrade: rollback is "restore the pre-upgrade
backup, run the previous images" ([procedure](../operations/release-rehearsals.md#roll-back-a-failed-upgrade)).

```bash
cd ~/opengtm-v3
docker compose down -v                                              # deletes every volume of this project: the backup is verified (section 14)
git checkout v3.0.0 && rm -f docker-compose.staging.yml
cp opengtm-v3.0.0.env .env                                          # the pre-upgrade .env
rm -rf data && cp -a opengtm-v3.0.0-data data
docker compose up -d postgres redis
docker compose exec -T postgres psql -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" \
  -c 'CREATE ROLE yupcha_app NOLOGIN' -c 'CREATE ROLE yupcha_runtime NOLOGIN'
docker compose exec -T postgres pg_restore -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" --exit-on-error < opengtm-v3.0.0.dump
docker compose up -d --build
```

Expected: the restore completes. If it stops on a role that already exists (a v3 database created its own roles),
read the error: that is the point of the drill, record it and the fix you used. Then `docker compose ps` shows the
v3 services; sign in at `http://localhost:3000` (tunnel) with the original v3 admin password; the three workspaces,
the leads and the two workbooks are there; the two queued runs are queued again and the v3 worker picks them up.
Pass criteria: v3.0.0 runs on the restored data with the original `.env`, and data written after the backup (the
Go-side completion and cancellation from section 15) is gone, which is the documented behaviour. Record the wall
time of the restore and anything that differs from the documented steps (this is the first execution of this path end
to end).

Do **not** start v4 against this database again to "retry": run section 14 from the restored state only after
reading the logs.

## 17. Evidence and teardown

```bash
cd ~/rehearsal
reh evidence
cd ~/opengtm && docker compose down -v ; cd ~/opengtm-v3 && docker compose down -v
tar -C ~/rehearsal -czf ~/rehearsal-evidence-$(date -u +%Y%m%d).tar.gz --exclude=.state rehearsal-evidence
```

`reh evidence` writes `SUMMARY.md` (every PASS/FAIL row with its time), host facts, Docker and Compose versions,
listening sockets, `ufw status`, image digests, `compose ps`, the last 2000 log lines of each service (setup token
redacted) and `.env` with every secret value replaced by `<redacted>`. Read `SUMMARY.md` and the logs for anything
that looks like a secret before you share the archive. Copy the archive to your laptop:

```bash
scp ops@<vps>:rehearsal-evidence-*.tar.gz .
```

Fill in the [evidence template](staging-rehearsal-evidence-template.md) from `SUMMARY.md` and the `manual/` files,
and link it from #120 together with the date, the VPS provider/plan, the release commit and the image digests.

### Teardown

1. Confirm the evidence archive is on your laptop and opens.
2. Optionally on the VPS: `cd ~/rehearsal && REHEARSAL_CONFIRM_DESTROY=yes reh teardown`.
3. **Destroy the VPS** in the provider console (not just power off: stopped servers and their disks can keep
   billing), then confirm it is gone from the server list and that no volume, snapshot, floating IP or backup option
   remains.
4. Revoke what you created for this day: the SSH key pair if it was generated for it (delete the public key at the
   provider, delete the private key locally), any provider API token, and any GitHub token you put on the host
   (there should be none).
5. Remove the host from `~/.ssh/known_hosts`: `ssh-keygen -R <vps-ip>`.
6. Note the destroy time and the total cost in the evidence template.

## What is automated and what is manual

| Part | How |
| --- | --- |
| Host preflight, tag checkout, digest verification, install from pinned tags, health, first-admin setup, demo seed, live smoke, fixture smoke on published images, backup, side-by-side restore, in-place restore, evidence | `scripts/staging/rehearse.sh` (sections 4 to 12, 17) |
| VPS provisioning, firewall, external port scan, UI login check | manual (sections 1 to 3, 7, 8) |
| v3.0.0 install, data creation, worker drain, upgrade, cross-upgrade verification, rollback | manual commands above (sections 13 to 16); `scripts/release/rehearse-upgrade.sh` automates the same on a throwaway database and can be run as a cross-check, but it builds images from source and needs several GB and the `v3.0.0` tag |
| arm64, live providers, failover | not covered |
