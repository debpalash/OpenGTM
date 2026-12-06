---
title: Move a Compose installation into Desktop
description: Import the PostgreSQL backup and encryption keys of a Docker Compose deployment into the OpenGTM Desktop local engine on Windows, then validate it with jobs paused.
sidebar:
  order: 4
---

`opengtm engine import-server` turns the backup of a Docker Compose deployment
into a local workspace in OpenGTM Desktop on Windows x64. Your records,
workbooks, run history, accounts and saved secrets come across. The server is
not changed: Desktop gets a copy.

## What you need

- **The server's database backup**: a `pg_dump -Fc` archive, the same one the
  [production checklist](/self-hosting/production/) tells you to keep.
- **The server's `.env` file.** The import reads `SECRET_KEY` and, if set,
  `SECRETS_MASTER_KEY` from it. Saved provider keys and workspace secrets are
  encrypted with these, and login sessions are signed with `SECRET_KEY`. A
  file with only those lines is enough.
- **OpenGTM Desktop on Windows x64 with an empty local engine**, at least as
  new as the server. See [Install the desktop app](/desktop-mobile/install-desktop/).
  The import refuses an engine that already holds a workspace. It does not
  merge.

All application state of a Compose deployment is in PostgreSQL. Redis holds
only live progress and is not copied.

## 1. Back up the server

On the server, in the directory with `docker-compose.yml`. Stop the services
that write so the backup is consistent, record the row counts, take the dump
and start the services again:

```bash
docker compose stop api-go worker-go scheduler-go

docker compose exec -T postgres psql -U yupcha -d yupcha -At -c "
  SELECT table_name || '=' || (xpath('/row/c/text()', query_to_xml(format(
    'SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text
  FROM information_schema.tables
  WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1" > server-counts.txt

docker compose exec -T postgres pg_dump -U yupcha -Fc yupcha > opengtm-server.dump

docker compose start api-go worker-go scheduler-go
```

Replace `yupcha` if you changed `POSTGRES_USER` or `POSTGRES_DB`.

Copy `opengtm-server.dump`, `server-counts.txt` and `.env` to the Windows
computer over a channel you trust. The dump and the keys together open every
saved secret.

## 2. Import into Desktop

The CLI ships inside the installation at `resources\engine\opengtm.exe`. With
the local engine stopped:

```powershell
opengtm engine import-server C:\Migration\opengtm-server.dump C:\Migration\server.env
```

If the local engine has never been started, the command installs it first. It
then:

1. Restores the archive into a new private PostgreSQL 16 database.
2. Checks the schema version. An archive from a newer OpenGTM than this Desktop
   is refused, and nothing is kept: update Desktop and run the import again. An
   older schema is upgraded with the engine's own migrations.
3. Stores the server's `SECRET_KEY` (and `SECRETS_MASTER_KEY`) as the engine's
   keys and generates every other engine credential fresh.
4. Prints the row count of every table as it was restored, one `table=count`
   line each, then stages the workspace.

Nothing is published until every step has succeeded. A failed import leaves the
engine empty, so you can run it again.

## 3. Validate records and history

Compare the printed counts with `server-counts.txt`. They are in the same
format, so every line should match.

Then start the engine and look for yourself:

```powershell
opengtm engine start
```

Open **OpenGTM → This computer** and sign in with your account from the server.
Imported jobs are paused: the API runs, the worker and scheduler do not, so
nothing is enriched, scheduled or sent while you review. Check that:

- your workspaces, workbooks and records are there,
- run history and outreach history read back,
- **Settings → Enrichment** and **AI Providers** show your saved provider keys masked, not as
  `••••••••`. A fully masked key means the keys in the env file were not the
  ones the server used.

## 4. Release the paused jobs

The server and Desktop now hold the same queued and scheduled work. Decide
which one continues, and stop the other, before you release Desktop's jobs.

```powershell
opengtm engine stop
opengtm engine resume-restored-jobs
opengtm engine start
```

Afterwards delete the copies of the dump and the env file, and
[take an encrypted Desktop backup](/desktop-mobile/install-desktop/#back-up-a-local-workspace).
That backup contains the engine's keys, including the server's `SECRET_KEY`.

## What does not come across

| Server setting | In Desktop |
| --- | --- |
| Provider keys, SMTP, SSO and other settings that exist only as variables in `.env` | Not imported. Enter provider keys in **Settings → Enrichment** (data providers) and **Settings → AI Providers** (models). Keys saved there on the server are in the database and do come across. |
| Default model provider | The local engine uses its bundled model by default. |
| `AUTOMATIONS_ENABLED`, `OUTREACH_PUBLIC_BASE_URL` | Outreach delivery is off until you give the engine a public origin. See the [native app guide](https://github.com/debpalash/OpenGTM/blob/main/apps/native/README.md#try-the-global-100-demo). |
| Database passwords, `INTERNAL_SERVICE_TOKEN`, `BROWSER_SERVICE_TOKEN` | Replaced by new engine credentials. |
| Live progress in Redis | Not copied. |

The import refuses:

- a server with `SECRETS_PROVIDER=vault_transit`, because the local engine
  cannot reach your Vault key,
- a server with a custom `YUPCHA_APP_DB_ROLE`,
- a database from the Python `v3.0.0` release. [Upgrade the server](/self-hosting/migrations/)
  to the Go runtime first, then back it up again,
- an archive that is not in `pg_dump` custom format, or from a PostgreSQL
  version newer than 16.

The import never replaces or merges into an existing local workspace. To reuse
a computer that has one, back that workspace up, then remove the engine's WSL
distribution with `wsl --unregister OpenGTM-Desktop`. This deletes the local
workspace permanently.

## What has been verified

On 30 November 2026 the import was run by hand on Windows, through the same
WSL transport the CLI uses, into a scratch copy of the engine distribution. The
source database was created by the server's own API and migrator binaries with
the Compose owner and database names. These held:

- an archive stamped with a newer schema version was refused and left the
  engine empty, and a second import into a staged engine was refused,
- all 96 tables had the same row counts as the source,
- the engine started on the imported workspace with jobs paused, and
  `resume-restored-jobs` started the worker and scheduler,
- the server's administrator signed in with the server password, and a record
  created on the server read back,
- a saved provider key decrypted with the server's `SECRET_KEY`, and, for a
  server that sets `SECRETS_MASTER_KEY`, only when that key was imported too,
- an archive one schema version behind was upgraded during the import.

`scripts/release/rehearse-compose-to-desktop.sh` automates the same checks from
a real Compose stack against the desktop runtime image.

Untested:

- an archive taken from a running Compose stack. The scripted rehearsal has
  passed up to taking that backup, and its import steps have not completed a
  run yet,
- the packaged `opengtm.exe` on a clean Windows installation,
- large databases. The largest archive imported was under 1 MB.
