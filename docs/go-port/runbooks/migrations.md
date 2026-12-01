# Schema migrations (Go runner)

The PostgreSQL schema is owned by `opengtm-migrate` (`apps/backend-go/cmd/migrate`, package
`internal/migrate`, [goose v3](https://github.com/pressly/goose) with the migrations embedded in the
binary). Deploys need neither `legacy/python` nor Alembic, except to upgrade a database that is
older than Alembic revision `e7b2c4d6f8a0` (see "Old Alembic databases").

## Where it runs

| Context | Command |
|---|---|
| docker compose | the one-shot `migrate` service (Dockerfile target `migrate`, image `opengtm-migrate-go:local`; the api image also carries `/opengtm-migrate`); every app service waits for it (`service_completed_successfully`) |
| bare metal | `make migrate` (builds `bin/opengtm-migrate`, runs `up`); `make build` also builds it |
| container | `docker run --rm -e DATABASE_URL=... opengtm-api-go:local` with `--entrypoint /opengtm-migrate` |
| CI (Go job) | `go run ./cmd/migrate up` against the service database |

```
DATABASE_URL=postgres://owner:...@host:5432/db opengtm-migrate [up]   # apply pending (default)
DATABASE_URL=...                               opengtm-migrate status # versions, applied or pending (read only)
                                               opengtm-migrate version
```

`DATABASE_URL` needs **owner** credentials: DDL, `CREATE EXTENSION pg_trgm` (trusted, so a database owner
can do it), and `CREATE ROLE` if the app role is missing. The migration role must bypass RLS (owner or
`rolbypassrls`); the `outreach_send_by_message_id` lookup is `SECURITY DEFINER` and owned by it. A
SQLAlchemy URL (`postgresql+psycopg://`) is accepted, so the old `DATABASE_URL` in `.env` keeps working.

| Variable | Default | Meaning |
|---|---|---|
| `YUPCHA_APP_DB_ROLE` | `yupcha_app` | NOLOGIN group role that gets the runtime grants (created if missing) |
| `YUPCHA_PROVISION_RUNTIME_ROLE` | off | `1/true/yes/on`: create or update the runtime login (same as the old Python job) |
| `YUPCHA_RUNTIME_DB_USER` | `yupcha_runtime` | runtime login (member of the app role, `CONNECT`, `USAGE` on `public`) |
| `YUPCHA_RUNTIME_DB_PASSWORD` | (required with provisioning) | its password; never logged |

## What `up` does

All of it runs under `pg_advisory_lock(0x4f47544d4d494752)` on a dedicated session, so two
`opengtm-migrate` processes (two replicas of a deploy job, compose plus a manual run) serialize: the
second waits, then finds nothing pending.

| Database state | Action |
|---|---|
| empty `public` schema | **baseline** (version 1): the schema at Alembic `e7b2c4d6f8a0`, `alembic_version` stamped `e7b2c4d6f8a0`, the app role created if missing and granted what Alembic granted (schema `USAGE`, DML on all tables, sequences, default privileges, `EXECUTE` on `outreach_send_by_message_id` with `PUBLIC` revoked) |
| `alembic_version` = `e7b2c4d6f8a0`, no `goose_db_version` | **adopt**: version 1 is recorded without running the baseline; the app role gets `SELECT` on `goose_db_version` |
| `goose_db_version` at version >= 1 | apply pending versions (2, 3, ...) |
| `alembic_version` = `3f4051627384` (the v3.0.0 head), no `goose_db_version` | **bridge**: one transaction applies the DDL of the eight Alembic revisions between `3f4051627384` and `e7b2c4d6f8a0` plus the queue steps (see "Upgrading a v3.0.0 installation"), stamps `e7b2c4d6f8a0`, then **adopts** as above and applies versions 2, 3, ... |
| any other Alembic revision (older, empty, several rows) | **refused**, nothing written; the message names both supported starting points, `3f4051627384` (v3.0.0) and `e7b2c4d6f8a0` |
| tables but neither version table | **refused** |

Each version runs in its own transaction (goose); a failure rolls that version back and exits non-zero.

## Startup check

api, worker and mcp (Go) refuse to start unless `goose_db_version` is at least
`config.RequiredGoSchemaVersion` (currently `10`). They no longer read `alembic_version`. A database
newer than the binary is accepted by this startup check, but compatibility must be
verified for each migration. Schema 5 requires the stopped-writer procedure below. Schemas 6 to 10
are additive (new nullable columns and tables; 8 adds `auth_sessions`, 9 adds the `push_devices` table with
row-level security by workspace like every tenant table, 10 adds `auth_pairings`): binaries built for the previous schema keep working against
them, so migrate first and then replace the binaries, with no stopped-writer window.
Error texts: `goose_db_version is missing ... run opengtm-migrate` (never migrated by Go, e.g. an
Alembic database not yet adopted) and `schema version N is below required M; run opengtm-migrate`.

`config.RequiredGoSchemaRevision` (`e7b2c4d6f8a0`) is now only the Alembic revision the baseline
reproduces and stamps; it stays equal to Python's `REQUIRED_GO_SCHEMA_REVISION`.

## Upgrading to schema 5

Schema 5 introduces shared Companies and People and changes legacy Lead uniqueness.
Older writers using `ON CONFLICT (workspace_id, company, city)` cannot write against
that schema. Do not perform a rolling upgrade with Go schema-4 binaries or Python
writers still running.

1. Back up the database and verify restoration in a disposable database. Record the
   current application commit and schema version.
2. Stop API, worker, scheduler, MCP, and any external jobs that write to this database.
   Keep them stopped while migrating and replacing binaries.
3. Run the schema-5 migration binary with owner credentials. A failed migration
   rolls back its transaction; inspect the error before restarting writers.
4. Deploy the matching schema-5 API, worker, scheduler, and MCP binaries together.
   Start them and check readiness, existing Lead/workbook reads, and a test import
   into Companies/People before reopening traffic.

There is no down migration. To roll back this upgrade, stop all new writers,
restore the verified pre-upgrade backup, and restart the matching old application.
Production staging and release acceptance remain tracked in
[release readiness](https://github.com/debpalash/OpenGTM/issues/120).

## Upgrading to schemas 8 to 10

Schema 8 adds `auth_sessions` ([device sessions](device-sessions.md)), schema 9 adds `push_devices` for phone
notifications and schema 10 adds `auth_pairings` ([device pairing](device-pairing.md)). All three ship in v4.0.0. The migrations only create tables and indexes, so there is nothing to back-fill
and no stopped-writer procedure of their own: run `opengtm-migrate`, then deploy the schema-10 binaries (they refuse
to start on an older schema). A binary built for schema 7 keeps working against the newer database during a rollout;
the tokens it issues are handled as tokens from before the upgrade. Nobody is signed out. See "Tokens issued before
the upgrade" in the device-sessions runbook for what happens to existing refresh tokens. Upgrading from v3.0.0 still
follows the stopped-writer procedure below.

## Python during the canary

This canary procedure applies through Go schema 4. Schema 5 ends simultaneous
Python/older-Go writes; follow the stopped-writer upgrade above.

The Python API, worker and scheduler still run against the same database. They read
`alembic_version` (readiness head check, `go_executor`), which the runner keeps at `e7b2c4d6f8a0` on
fresh and adopted databases; later Go migrations never change it. Rules while Python is still deployed:

- Go migrations after the baseline must be **additive and backward compatible** with the Python code at
  `86f41c6` (new tables, nullable columns, new indexes); no renames, drops or new NOT NULL columns
  without a default.
- Do not run `alembic upgrade` / `alembic downgrade` on a Go-managed database. (`upgrade head` is a no-op
  at `e7b2c4d6f8a0`; anything else breaks the stamp contract.)
- The Python `migrate` job (`python -m apps.api.scripts.migrate`) is retired; compose no longer runs it.

## Upgrading a v3.0.0 installation

`opengtm-migrate` upgrades a v3.0.0 (Python) installation directly, with no intermediate release and no Python:
back up first (the upgrade is forward-only), keep the same `SECRET_KEY`, then

```
docker compose run --rm migrate                                      # bridge 3f4051627384 -> baseline, adopt, apply 2..N
docker compose run --rm -v /path/to/v3/data:/v3data:ro migrate import-v3 --data-dir /v3data --dry-run
docker compose run --rm -v /path/to/v3/data:/v3data:ro migrate import-v3 --data-dir /v3data
```

These are the migration steps only. The whole procedure for the v4.0.0 release (stopping v3.0.0, the backup, the
two secrets a v3.0.0 `.env` lacks, starting the Go stack) is the README section "Upgrade an existing Python
installation".

### The bridge (`internal/migrate/bridge/`)

Runs only when `alembic_version` is exactly `3f4051627384`, in one transaction under the advisory lock. It is the
SQL Alembic itself renders for `alembic upgrade 3f4051627384:e7b2c4d6f8a0 --sql` (eight pure-DDL revisions: new
tables, columns, indexes, RLS, grants) with only the transaction control, the `alembic_version` updates and
`CONCURRENTLY` removed and the role name parameterised, followed by the queue steps of the cutover runbook
(`processing` -> `pending`; `jobs.workspace_id` filled from the entity or payload; pending rows with no derivable
tenant failed with a reason; pending `executor='python'` -> `go`). Acceptance: a `pg_dump --schema-only` of a v3.0.0
database after the bridge equals, line for line, one built by the real Alembic chain to `e7b2c4d6f8a0` plus Go
migrations 2..N (empty diff; the Go test `TestBridgeUpgradesV3DatabaseToTheBaselineSchema` asserts the same on a
structural fingerprint). A failure anywhere rolls everything back, leaving the v3.0.0 database untouched.

### `opengtm-migrate import-v3 --data-dir DIR [--dry-run]`

Copies the SQLite stores v3.0.0 keeps under its `data/` directory. SQLite files are read from a private snapshot and
never modified. Ciphertext (`enc:v1:`) is copied verbatim and never decrypted: **the Go services must run with the
same `SECRET_KEY` as v3.0.0**, otherwise workspace secrets cannot be read. Each store (SQLite file) is one
transaction; rows are inserted with `ON CONFLICT DO NOTHING`, so a re-run is a no-op and never reverts a change made
in the Go app. Row-level-security tables are written per workspace with `app.workspace_id` set. After each store the
tool counts the source keys now present in PostgreSQL and exits non-zero on any shortfall. `--dry-run` does everything
and rolls back. Unmapped SQLite tables are listed with row counts under "NOT MIGRATED".

Inventory (v3.0.0 data directory):

| SQLite file / table | PostgreSQL destination |
|---|---|
| `workspaces.db`: workspaces, workspace_members, user_active_workspace, workspace_oidc_identities, workspace_scim_tokens, workspace_settings (encrypted secrets, copied verbatim), workspace_member_permissions, workspace_scim_users, workspace_scim_groups, workspace_scim_group_members | same-named tables |
| `data.db`: settings (provider API keys, plaintext in v3; the internal `__stores_backend` marker is not copied) | `app_settings` |
| `chat_history.db`: conversations, messages, tool_approvals | `chat_conversations`, `chat_messages`, `chat_tool_approvals` |
| `functions.db`: functions | `workbook_functions` |
| `chat_memory.db`: memories | `chat_memories` |
| `leads.db`, `outreach.db`, `signals.db` (top level and `workspaces/*/leads.db`): written by v3.0.0 only when `PG_LEAD_STORE` is off or its login is a superuser/BYPASSRLS role; a default install has none | **no destination**. A non-empty one makes `import-v3` stop before writing (message names the file and the v3.0.0 step, `scripts/migrate_sqlite_to_pg.py`); `--skip-unmigrated` leaves those rows behind. A default install's leads, outreach and signals are in PostgreSQL and are upgraded in place by the bridge |
| `enrichment_cache.db` | no destination (a cache with a per-row expiry; rebuilt on demand; never stops the import) |
| `openmemory.db` | no destination (optional third-party backend; never stops the import) |

Skipped with a count: chat conversations with no workspace or user (invisible in v3.0.0 too) and their messages.
Everything that was already in PostgreSQL in v3.0.0 (leads, workbooks, outreach, signals, jobs, users, audit)
is upgraded in place by the bridge and keeps its `workspace_id`; nothing is copied for it.

## Other Alembic databases

Any revision other than `3f4051627384` and `e7b2c4d6f8a0` is refused. Bring such a database to one of them with the
legacy tool for that release (`alembic upgrade 3f4051627384` or `e7b2c4d6f8a0`), then run `opengtm-migrate`.

Migrating SQLite data to PostgreSQL for installations that never ran the v3.0.0 SQLite-to-Postgres step
(`sqlite-to-postgres.md`, plan 01) is a separate one-off Python tool and still needs `legacy/python`.

## Adding a migration

1. Add `apps/backend-go/internal/migrate/migrations/NNNNN_name.sql` with the next number and goose
   annotations (`-- +goose Up`; `-- +goose StatementBegin` / `StatementEnd` around `$$` bodies;
   `-- +goose NO TRANSACTION` for `CREATE INDEX CONCURRENTLY`). Up only. New tables owned by the
   migration role get the app-role grants through the default privileges the baseline set; tenant tables
   still need their RLS (`ENABLE` + `FORCE` + `workspace_isolation` policy) in the same file.
2. `make -C apps/backend-go schema` (= `scripts/go_schema_dump.sh`): runs the Go runner on a scratch
   database in the test Postgres container and rewrites `internal/db/schema.sql` from `pg_dump`.
   `scripts/go_schema_dump.sh --check` only diffs.
3. `make -C apps/backend-go sqlc`; bump `config.RequiredGoSchemaVersion` if the Go code needs the change.
4. CI: the Go job migrates its database with the runner, and the integration test
   `TestSchemaSQLMatchesMigrations` (internal/migrate) fails when `schema.sql` does not describe what the
   migrations build (catalog comparison, no `pg_dump` needed).

The baseline file (`internal/migrate/baseline/e7b2c4d6f8a0.sql`) is never edited.

## Verification

```
opengtm-migrate status        # 1  baseline (Alembic e7b2c4d6f8a0)  applied <time>
psql "$DATABASE_URL" -Atc "SELECT version_num FROM alembic_version"   # e7b2c4d6f8a0
```

Tests: `go test -tags integration ./internal/migrate/` (fresh, adopt, refuse, idempotent, concurrent,
startup check, runtime login, schema.sql parity). `MIGRATE_ALEMBIC_DATABASE_URL=<an Alembic-built
database at e7b2c4d6f8a0>` adds a read-only catalog and grant comparison against it.

Known, harmless difference: three expressions Alembic created as
`ANY ((ARRAY['a'::character varying, ...])::text[])` (`ck_workbook_spend_status`,
`uq_connector_runs_active`, `uq_jobs_fire_key_active`) are stored by the baseline in the equivalent form
Postgres prints after a dump reload, `ANY (ARRAY[('a'::character varying)::text, ...])`. Adopted databases
keep the original form.
