# Release rehearsals

Scripted gates for the release-readiness checklist in [issue #120](https://github.com/debpalash/OpenGTM/issues/120).
Each script runs against a throwaway Docker Compose project, prints `PASS` or `FAIL` per step, exits non-zero on
the first failure, and removes everything it created.

| Script | What it proves |
|---|---|
| `scripts/release/rehearse-install.sh` | A clean checkout starts with the default Compose stack, first-run setup works through the API, login works, the demo workbook seeds and reads back, the UI and `/healthz` answer. The images are built with the Go toolchain `go.mod` names. |
| `scripts/release/rehearse-backup-restore.sh` | A `pg_dump -Fc` backup restores into a fresh stack with identical row counts in every table, the admin logs in with the old password, and a saved provider key still decrypts. |
| `scripts/release/rehearse-upgrade.sh` | A real v3.0.0 installation (built from the tag's own code and migrations, seeded through its API, with runs still queued) is refused by the Go binaries until migrated, bridged by the Go migrator and imported without losing a row; a queued v3 run is cancelled and another completes on the Go worker; the same accounts log in and see every seeded item, their own workspace only. |
| `scripts/release/rehearse-smoke.sh` | On a fresh stack: authentication, REST, CSV import, a workbook enrichment run against the provider simulator, the SSE stream, tenant isolation, an audience and a webhook destination, outreach, and the MCP server over stdio and SSE. |
| `scripts/release/rehearse-compose-to-desktop.sh` | The `pg_dump -Fc` backup of a seeded Compose stack imports into an empty OpenGTM Desktop engine (`opengtm engine import-server`) with identical row counts in every table, jobs stay paused until released, the admin logs in with the old password, and a saved provider key still decrypts. A newer schema and a non-empty engine are refused. Not run to completion yet (see "Compose to Desktop"). |

CI runs the first four on every push to `main` and on demand (`.github/workflows/release-rehearsals.yml`), in three jobs:

- **amd64**: those four scripts on linux/amd64 images.
- **arm64**: the install rehearsal and the smoke tests on a native linux/arm64 runner, with images built there
  (`REHEARSAL_EXPECT_ARCH=linux/arm64` fails the run if the images are anything else). The upgrade and
  backup/restore drills are not repeated on arm64.
- **release-build**: the six image builds of `release.yml` for `linux/amd64,linux/arm64` without pushing, so a
  broken multi-arch build is found before a tag is pushed. It builds; it does not start the emulated images.

They are not in the pull request workflow because building every image and running full stacks takes far longer
than the ~5 minutes a PR should wait. To run them for a branch: `gh workflow run release-rehearsals.yml --ref <branch>`.

## Running them

Needs Docker with Compose v2.24 or newer, `curl`, `python3` and several GB of free disk for the images (the first
run builds them; later runs reuse the layer cache). Run from anywhere inside the checkout:

```sh
scripts/release/rehearse-install.sh
REHEARSAL_NO_BUILD=1 scripts/release/rehearse-backup-restore.sh   # reuse the images the first run built
REHEARSAL_NO_BUILD=1 scripts/release/rehearse-upgrade.sh          # needs the v3.0.0 tag: git fetch origin tag v3.0.0
REHEARSAL_NO_BUILD=1 scripts/release/rehearse-smoke.sh            # also builds the mcp and provider simulator images
```

| Variable | Effect |
|---|---|
| `REHEARSAL_NO_BUILD=1` | do not build; require the images from an earlier rehearsal |
| `REHEARSAL_KEEP=1` | leave the stack running afterwards (the script prints the `down -v` command) |
| `REHEARSAL_PRUNE_IMAGES=1` | also delete the rehearsal images at the end |
| `REHEARSAL_HEALTH_TIMEOUT` | seconds to wait for health (default 240) |
| `REHEARSAL_TMPDIR` | where the generated env file lives (default `~/.cache`; `/tmp` may be RAM-backed) |
| `REHEARSAL_EXPECT_ARCH` | fail the install rehearsal unless the built images are this platform (e.g. `linux/arm64`) |

### How they stay out of the way

- The Compose project is `opengtm-rehearsal-<pid>`. Teardown is a trap that runs `docker compose -p <project>
  down -v --remove-orphans`, so it cannot touch another project, and it reports how many containers and volumes
  are left (0).
- Host ports (web, API, Postgres, Redis) are random free loopback ports, passed through the `PORT`, `API_GO_PORT`,
  `POSTGRES_PORT` and `REDIS_PORT` variables the root `docker-compose.yml` already reads. The defaults are
  unchanged.
- `lead_net` is pinned in the root file (`LEAD_NET_SUBNET`, default `172.29.250.0/24`). The rehearsal picks an unused
  `10.1xx.x.0/24` instead, outside Docker's own default pools, because Compose creates the project's other
  networks in parallel and a 172.x pin can race with them.
- `scripts/release/rehearsal.compose.yml` resets the fixed `container_name`s, uses separate image tags
  (`opengtm-rehearsal-*:local`), ignores a repo-root `.env`, and seeds the demo workbook without starting its
  enrichment run (that run calls external providers).
- Secrets are generated per run with the same variables `scripts/install.sh` writes into `.env`.
- Only `rehearse-smoke.sh` layers `scripts/release/rehearsal.smoke.compose.yml` on top: it allow-lists the provider
  simulator's service name for egress (honoured because that stack runs with `APP_ENV=bench`), mounts the connector
  directory with the fixture connector, and gives the `mcp` and `providersim` services rehearsal image tags.

## What each step checks

### `rehearse-install.sh`

1. **Installer**: `scripts/install.sh --no-start`, run in a scratch copy, writes a `.env` with the five generated
   secrets, and `docker compose config` accepts that file. (The stack itself then runs on the rehearsal's own env
   file, which has the same variables plus random ports and its own subnet. `install.ps1` is not exercised.)
   **Toolchain pin**: the Go version in the Dockerfiles equals the `toolchain` line of `go.mod` (the official
   `golang` image never upgrades itself to it, so a stale pin would ship a standard library govulncheck does not
   scan). **Build or reuse the images**, check they are all one platform, and **start the default stack** from
   empty volumes (postgres, redis, `migrate`, `api-go`, `worker-go`, `scheduler-go`, `browser`, `nginx`).
2. **Healthy**: `migrate` exited 0, the long-running services are running and not unhealthy, `/healthz` answers
   through nginx.
3. **First-run setup**: `GET /auth/setup/status` says setup is required; the one-time setup token is read from the
   `api-go` log (as the README tells a user to); `POST /auth/setup` creates the admin and the `Main` workspace; the
   status then reports setup closed.
4. **Login**: `POST /auth/token`, then `GET /auth/me`.
5. **Seed and read back**: the compose `demo` profile (`cmd/seed`) creates the demo workbook;
   `GET /api/workbooks/` lists it and `GET /api/workbooks/demo-zero-key-firstrun` returns 25 rows and 10 columns.
6. **UI and health**: `GET /` returns the HTML shell, the referenced `/assets/*.js` bundle is served, `/healthz`
   returns 200, and the API's `GET /health` reports the newest release of `CHANGELOG.md` as its version.

Expected tail:

```
== Fresh-install rehearsal summary (project opengtm-rehearsal-3750326) ==
  PASS build or reuse the stack images
  ...
  PASS /healthz
RESULT: PASS
teardown: project opengtm-rehearsal-3750326 removed (containers and volumes left: 0)
```

### `rehearse-backup-restore.sh`

Steps 1 to 5 of the install rehearsal, then:

1. Saves a provider key through `PUT /api/settings/providers/anthropic` and reads it back. The API returns the key
   masked from its decrypted value (first 8 characters, last 4), so a matching mask proves the stored secret
   decrypts.
2. Stops `api-go`, `worker-go` and `scheduler-go` (a consistent backup needs no writers) and records the row count of
   every table in `public`.
3. `pg_dump -Fc`, and checks the archive lists data for `public.users`.
4. `docker compose down -v`: the database volume is destroyed.
5. Starts a fresh Postgres, creates the `yupcha_app` and `yupcha_runtime` roles (roles are cluster-level and not in a
   dump of one database, but the dump's `GRANT`s name them), runs `pg_restore --exit-on-error`, and compares the
   row counts of all tables **before any application service starts**.
6. Starts the rest of the stack (`migrate` is a no-op on a restored database and re-provisions the runtime login),
   waits for health, and checks: setup is still closed, the admin logs in with the old password, the demo workbook
   reads back, the saved provider key still decrypts, the UI and `/healthz` answer.

**The restored stack must use the same `SECRET_KEY`.** Provider keys and other stored secrets are encrypted with a
key derived from it, and sessions are signed with it. The drill reuses the first stack's env file, as an operator
restoring on the same host reuses `.env`. With a different `SECRET_KEY` the database restores, but every saved secret
reads back as an undecryptable `••••••••` and has to be entered again. Back up `.env` together with the database,
and keep it separate from the database dump.

### `rehearse-upgrade.sh`

Builds a real v3.0.0 installation in a container from `git archive v3.0.0` with that tag's locked dependencies:
its Alembic builds the database (head `3f4051627384`), then `scripts/release/v3-seed.py` starts the v3 API and
creates, through HTTP, an admin, a non-admin member of one workspace, three workspaces, a saved provider key, an
encrypted workspace secret (HubSpot token), leads in each workspace, an outreach sequence with an enrolment, a
workbook function, and two workbooks with a formula column whose runs are **queued** (no v3 worker runs, so the
jobs stay pending); with v3's own code, a chat conversation, a signal and an LLM usage row. Its SQLite data
directory is left in a host directory. `--python-ref <ref>` builds another ref (the checks assume v3.0.0's data
model). The seed follows the default deployment path (the v3 application connects as a non-superuser role), and
the script fails if any SQLite lead/outreach/signal store appears.

Then, in order:

1. **Interrupted queue.** One queued run is put in the state a killed v3 worker leaves (`processing`, and without
   the tenant column older Python rows lack); a pending job that names no workspace at all is added. The row count
   of every v3 table is recorded.
2. **`.env`.** A v3.0.0 `.env` (the variables v3.0.0's installer wrote) is refused by Compose because
   `INTERNAL_SERVICE_TOKEN` and `BROWSER_SERVICE_TOKEN` are missing, and accepted after the command of the README's
   upgrade step 2.
3. **Startup schema check.** `api-go` and `worker-go` exit non-zero on the un-migrated database with
   `goose_db_version is missing ... run opengtm-migrate`.
4. **Bridge.** `docker compose run --rm migrate`: Alembic is stamped `e7b2c4d6f8a0`, the schema is at the binary's
   latest migration, no job is left `processing`, the interrupted job is pending for the Go worker with its
   workspace restored from its payload, the tenant-less job is failed with
   `cutover: no workspace_id and no entity to derive it from`, the completed job is kept, the collection ledger
   marker is `postgres`.
5. **Import.** `migrate import-v3 --dry-run` writes nothing; `migrate import-v3` twice (the second run inserts
   nothing). Every table that existed in the v3 database still has the same number of rows.
6. **Cancellation.** The API is started without a worker; the v3 admin logs in with the v3 password and stops one
   queued run through `POST /api/workbooks/{id}/stop`; its job is `cancelled`.
7. **Queued-job recovery and result persistence.** The whole stack starts. The other run, queued by v3 and
   interrupted, completes on the Go worker; its formula results are read back through the API. The cancelled run
   stays cancelled and its workbook has no results. `suppressnorm` runs.
8. **Read-back.** Workspaces, leads (each visible only in its workspace), the outreach sequence, enrolment and
   signal, the function, the conversation and both messages, the provider key (the mask is derived from the stored
   value), and the workspace secret: `source: workspace` in its workspace, `unset` in another, stored as `enc:v1:`
   ciphertext, never echoed.
9. **Internal accounting.** The LLM usage v3 recorded reads back for its workspace and is zero for another.
10. **Tenant isolation.** The v3 member, with the v3 password, lists only their workspace and gets 403/404 on four
    routes with another workspace's id (the admin can read the same data, so the refusal is about membership). As
    the runtime database role (not a superuser, no `BYPASSRLS`), nine tenant tables return no row without a
    workspace set and no foreign row with one. The job queue (`jobs`) is not one of them: it is a single table
    the worker claims from across workspaces and has no row-level security, so code scopes it with an explicit
    workspace predicate. The step prints every table that has a `workspace_id` column but no forced row-level
    security, for review.

What it does not do: run a v3 worker (so the drain itself, waiting for `processing` to reach zero, is the
operator's step and only its aftermath is rehearsed), decrypt the workspace secret (decryption of v3 ciphertext
with the same `SECRET_KEY` is covered by the Go unit tests over `apps/backend-go/testdata/secrets/python_vectors.json`),
or use a data set larger than a few rows per table.

### `rehearse-smoke.sh`

Starts the default stack plus the provider simulator (`apps/backend-go/cmd/providersim`, Compose profile `bench`)
with `APP_ENV=bench`, `EGRESS_ALLOW_HOSTS=providersim` and a connector directory holding the built-in manifests and
one fixture connector (`scripts/release/fixtures/providersim_email.yaml`) that calls the simulator. `bench` is not a
development value, so the production startup checks apply. No request leaves the Compose network. After login, a
failing check does not stop the run: one run reports every failure.

| Area | What is checked |
|---|---|
| Authentication | first-run setup with the logged token, login, `/auth/me`; no token, a forged token and a wrong password get 401; a second `/auth/setup` is refused |
| REST | workspaces, a second workspace, workbook create and read, lead create and list |
| Import | CSV-shaped rows into a workbook (preview, header mapping, read-back); CSV into Companies, where the same idempotency key replays |
| Workbook enrichment | a run with a formula column and an email waterfall whose only provider is the simulator connector; the `run_workbook` job completes on the `go` executor, the cell values of every row read back through the API, and the simulator counted the calls |
| SSE | `POST /api/events/ticket`, then `GET /api/events?ticket=` through nginx for 20 s: `text/event-stream`, frames arrive, the ticket is single-use, no ticket gets 401 |
| Tenant isolation | the workbook and the imported companies are not visible with the second workspace's id |
| Audiences and destinations | an audience refresh picks up the leads; a webhook destination delivers every member to the simulator and the run records it |
| Outreach | SMTP reports unconfigured; a sequence is created; of two leads one is enrolled and the one with a suppressed address is skipped; a forged unsubscribe token gets a 4xx; nothing is sent |
| MCP | a read-only workspace token; over stdio with the README's command: `initialize`, `tools/list`, `find_leads` returns the lead created through REST, `create_lead` is refused, a forged token gets nothing; over SSE with `docker compose --profile mcp up`: `GET /sse`, `POST /message` with and without the token |
| Browser service | inside its container, `GET /v1/health` answers 401 without the service token and reports the browser `ready` with it (no page is fetched: that would need the public web) |
| End state | every service is still running and no job failed |

### Live-provider validation

None of the rehearsals sends traffic to a real provider, CRM, mailbox, ad platform or LLM, and nobody has been
authorized to do so as part of a release gate. What that leaves unverified for a release, and needs credentials and
an explicit go-ahead from whoever owns the accounts:

- one enrichment per provider family you rely on (search, email finder, email verification, LLM) with a real key;
- SMTP sending and IMAP reply polling against a real mailbox (the Go integration tests use an in-process SMTP
  server; the production mailer requires verified TLS, so a fixture server cannot stand in for it);
- one delivery per destination type in use (HubSpot, Salesforce, Sheets, Airtable, Slack, ad audiences, warehouse);
- browser-dependent collection (`collect`, page scraping) against the public web.

Integrations report `beta` maturity until a controlled-live certificate exists; see
[integration certification](integration-certification.md).

### `rehearse-compose-to-desktop.sh`

Not in the CI workflow: it needs the desktop runtime image (`npm run build:engine` in `apps/native`, or
`REHEARSAL_DESKTOP_IMAGE`) and `node`. Steps 1 to 5 of the install rehearsal, then:

1. Saves a provider key, stops the writers and records the row count of every table, as the backup drill does.
2. Takes the `pg_dump -Fc` backup, and a second one after stamping the database with schema version 999999.
3. Starts a container from the desktop runtime image with no network and copies this checkout's `engine.py` and
   `maintenance.py` over the image's. The import itself runs through the CLI's own code
   (`apps/native/desktop/server-import.mjs`, driven by `apps/native/scripts/rehearse-server-import.mjs`), with
   `docker exec` in place of the WSL transport.
4. The archive at schema version 999999 must be refused and leave the engine empty.
5. Imports the real backup with the stack's env file and compares the row counts the import reports with the
   server's, before any desktop service starts. A second import must be refused.
6. Starts the engine: the API runs, the worker and scheduler do not. Setup is closed, the admin logs in with the
   server password, the demo workbook reads back and the provider key decrypts.
7. Stops the engine, runs `resume-restored-jobs`, starts it again and checks that the worker and scheduler run and
   the earlier session is still valid.

**Status.** On 2026-11-30 the script passed through step 2 on Windows (Git Bash, Docker Desktop). The Docker engine on
that machine then stopped answering, so steps 3 to 7 have not completed a run. The same checks were made by hand
that day in a scratch WSL 2 distribution imported from the desktop runtime archive, over the real `wsl.exe`
transport, with the engine running in a private network namespace. The source there was a database built by the
same `opengtm-migrate` and `api` binaries with the Compose owner and database names (`yupcha`), not a Compose stack.
Results: newer-schema and second-import refusals, identical counts for all 96 tables, paused jobs and their release,
login with the server password, a record read, the provider key decrypted with `SECRET_KEY` and with
`SECRETS_MASTER_KEY` (and unreadable when the master key was left out), and an archive at schema version 6 upgraded
to 7. Run the script once on a machine with the runtime image before relying on it as a gate.

## Upgrade from v3.0.0

The supported path is v3.0.0 directly to 4.x, with no intermediate release. It is forward-only: take and verify a
backup first (see "Back up"); rolling back means restoring that backup and running the v3.0.0 images. Keep the
v3.0.0 `SECRET_KEY` (workspace secrets are copied still encrypted). See the
[migration guide](../go-port/runbooks/migrations.md#upgrading-a-v300-installation) for the SQLite store mappings.

Read the limits below before stopping the stack. Rehearse on an isolated copy first. Run the commands from
the existing installation directory so the Compose project and its volumes stay the same. Use the original
database user and database name in place of the defaults if you changed them.

```bash
# On v3.0.0, stop intake. Repeat the query until the count reaches zero.
docker compose stop api scheduler
docker compose exec -T postgres psql -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" \
  -Atc "SELECT count(*) FROM jobs WHERE status = 'processing'"
```

```bash
# Stop the worker, save the database and check that the archive lists tables.
docker compose stop worker
docker compose exec -T postgres pg_dump -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" -Fc > opengtm-v3.0.0.dump
docker compose exec -T postgres pg_restore --list < opengtm-v3.0.0.dump | head
cp .env opengtm-v3.0.0.env && cp -a data opengtm-v3.0.0-data
```

Secure the dump, environment and data directory outside the checkout. Verify the backup before continuing.

```bash
docker compose down  # keep the volumes
git fetch origin tag v4.0.0 && git checkout v4.0.0
printf 'INTERNAL_SERVICE_TOKEN=%s\nBROWSER_SERVICE_TOKEN=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" >> .env
docker compose up -d postgres
docker compose run --rm migrate
docker compose run --rm -v "$PWD/data:/v3data:ro" migrate import-v3 --data-dir /v3data --dry-run
```

Resolve any reported blockers before importing. If Compose reports missing settings, retain the original
`SECRET_KEY` and `POSTGRES_PASSWORD` and supply `YUPCHA_RUNTIME_DB_PASSWORD` if missing.

```bash
docker compose run --rm -v "$PWD/data:/v3data:ro" migrate import-v3 --data-dir /v3data
docker compose up -d --build --remove-orphans
docker compose run --rm --entrypoint /suppressnorm worker-go --dry-run
```

Review the suppression changes, then repeat the last command without `--dry-run`. Sign in with your existing
account and check your workspaces before resuming intake. See the [release notes](../releases/v4.0.0.md)
and [cutover runbook](../go-port/runbooks/15-cutover.md) for operator changes.

Known limits, all reported by `import-v3` rather than hidden:

- A default v3.0.0 install keeps leads, outreach history and signals in PostgreSQL, not in SQLite files. Established
  by running the quick start from the tag (`scripts/install.sh`, then `docker compose up`, the seed service, then a
  lead and an outreach sequence with an enrolled lead through the API): the api connects as `yupcha_runtime`
  (a non-superuser, from `APP_DATABASE_URL`), the rows land in `leads` and `outreach_sequences`, and `data/` holds only
  `workspaces.db`, `data.db` and `chat_history.db`. `signals.db` is documented in the v3.0.0 source as no longer
  written or read. The bridge upgrades those PostgreSQL rows in place; `import-v3` has nothing to copy for them.
- v3.0.0 falls back to per-workspace SQLite `leads.db` files (and `outreach.db`/`signals.db`) only when `PG_LEAD_STORE`
  is off or its database login is a superuser/BYPASSRLS role (the rehearsal hit this when its first seed ran as the
  database owner). `import-v3` does not copy those files. It therefore **stops before writing anything** when one has
  rows, naming the file and the v3.0.0 step to run first (`scripts/migrate_sqlite_to_pg.py`, in `apps/api/scripts/`
  of the v3.0.0 tree); `--skip-unmigrated` imports the rest and leaves those rows behind in the SQLite files.
  Empty files do not stop it.
- `enrichment_cache.db` (a provider-result cache with an `expires_at` per row) and `openmemory.db` (an optional
  third-party memory backend) are not imported and never stop the import; the cache is rebuilt on demand.
- Pending jobs with no derivable workspace are failed with a reason by the bridge; running jobs are re-queued.
- Not covered by the rehearsal: SCIM/OIDC rows, per-workspace SQLite stores, and real provider traffic. The
  integration tests cover the import of the SCIM/OIDC/permission tables from committed fixtures.

## Operator procedures

Migrations are forward-only. There is no down migration and no supported schema downgrade. **Rollback means
restoring the backup taken before the upgrade and running the previous images.**

### Back up

Before every upgrade, and on a schedule:

```sh
docker compose stop api-go worker-go scheduler-go     # consistent backup: no writers (add mcp if you run it)
docker compose exec -T postgres pg_dump -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" -Fc > opengtm-$(date +%F).dump
docker compose exec -T postgres pg_restore --list < opengtm-$(date +%F).dump | head   # the archive must list tables
cp .env opengtm-env-$(date +%F).bak                    # SECRET_KEY lives here: store it apart from the dump
docker compose start api-go worker-go scheduler-go
```

Also copy any bind-mounted data directory you use (`data/`). Record the image tags or commit you were running.
A backup you have not restored is not a backup: run `rehearse-backup-restore.sh` on the release candidate, and
restore your own dump into a scratch project at least once.

### Restore (same host or a new one)

1. Put the original `.env` in place (same `SECRET_KEY`, `POSTGRES_PASSWORD`, `YUPCHA_RUNTIME_DB_PASSWORD`).
2. `docker compose up -d postgres redis` on an empty database volume (`docker compose down -v` first if you are
   replacing a damaged one; that deletes the old data).
3. Create the roles the dump's grants name:

   ```sh
   docker compose exec -T postgres psql -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" \
     -c 'CREATE ROLE yupcha_app NOLOGIN' -c 'CREATE ROLE yupcha_runtime NOLOGIN'
   ```

4. `docker compose exec -T postgres pg_restore -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" --exit-on-error < opengtm-YYYY-MM-DD.dump`
5. `docker compose up -d`. The `migrate` service re-provisions the runtime login and applies migrations newer than
   the dump, if any.
6. Check `/healthz`, log in, open a workbook, and confirm a saved provider key still shows as configured (not
   `••••••••`).

### Roll back a failed upgrade

1. Stop everything that writes: `docker compose down` (keep volumes).
2. Check out the previous release tag (or pull the previous image tags) and restore the pre-upgrade `.env`.
3. Replace the database with the pre-upgrade backup: remove the database volume
   (`docker compose down -v` deletes **all** volumes of the project, so only do this once you hold a verified
   backup) and follow "Restore" above, starting the **previous** images.
4. Do not start the newer images against the restored database again until the cause is understood. Data written
   after the backup (including after a partial upgrade) is lost; export anything you need from the failed stack
   first.

Do not run the newer `migrate` against a database and then switch back to older binaries: the older Go binaries
check `goose_db_version` and accept a newer schema, but compatibility is not verified for any migration (schema 5
in particular needs all writers stopped and replaced together; see `docs/go-port/runbooks/migrations.md`).
