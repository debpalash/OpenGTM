# v4.0.0 staging rehearsal: evidence

Copy this file, fill it in from `rehearsal-evidence/<timestamp>/SUMMARY.md` and the `manual/` notes, and link it from
[#120](https://github.com/debpalash/OpenGTM/issues/120). Procedure: [staging-rehearsal.md](staging-rehearsal.md).
Write `PASS`, `FAIL` or `NOT RUN` in every Result cell; a `FAIL` or `NOT RUN` needs a sentence under "Findings".
Do not paste secrets, setup tokens, passwords or real customer data. Only fixtures and the zero-key demo were used:
confirm that below.

## Run

| Field | Value |
| --- | --- |
| Date (UTC) and operator (name or agent) | |
| VPS provider, plan, region, server ID | |
| Image of the host (`/etc/os-release`), kernel | |
| vCPU / RAM / disk | |
| Docker Engine, Compose, buildx versions | |
| Release tag and commit (`commit.txt`) | `v4.0.0` / `e16360c98cc3b87bfe33f41e4515d671e999f818` expected |
| Tools checkout ref (`scripts/staging/rehearse.sh`) | |
| Evidence directory / archive and its sha256 | |
| Only fixtures and the zero-key demo used; no real provider key, SMTP/IMAP credential, CRM token or customer data on the host | yes / no |
| Firewall: only SSH open (`ufw-status.txt`) | |
| VPS destroyed at (time) and cost for the day | |
| Tokens and keys revoked (SSH key, provider API token, any GitHub token) | |

Image digests (from `expected-digests.txt`, verified against GHCR in section 5):

| Image | Digest in the release notes | Digest GHCR served | Match |
| --- | --- | --- | --- |
| `ghcr.io/debpalash/opengtm-api:v4.0.0` | | | |
| `ghcr.io/debpalash/opengtm-worker:v4.0.0` | | | |
| `ghcr.io/debpalash/opengtm-scheduler:v4.0.0` | | | |
| `ghcr.io/debpalash/opengtm-migrate:v4.0.0` | | | |
| `ghcr.io/debpalash/opengtm-mcp:v4.0.0` | | | |
| `ghcr.io/debpalash/opengtm-browser:v4.0.0` | | | |
| `postgres:16-alpine`, `redis:7-alpine`, `nginx:alpine` (not pinned by Compose; from `docker-images.txt`) | | | |

## Results by #120 criterion

| # | Criterion of #120 | Runbook section | Result | Evidence (file or link) |
| --- | --- | --- | --- | --- |
| 1 | Record candidate commit, deployment shape, runtime versions, image digests, passing CI | 4, 5 | | `commit.txt`, `expected-digests.txt`, `imagetools-*.txt`; CI runs: link the ones from the readiness doc |
| 2 | Smoke-test the published images with the browser service on a supported architecture (amd64 here) | 6, 9 | | `compose-ps.txt`, `compose-images.txt`, `rehearse-smoke.log` |
| 3 | Fresh Compose installation and first-admin setup | 6, 7 | | `results.tsv` rows for setup and login, `logs/api-go.log` (token redacted), `manual/ui-login.txt` |
| 4 | Python upgrade: preconditions, worker drain, tenant/job backfill, workspace metadata/secrets/ledger, startup schema checks | 13, 14 | | `manual/upgrade-terminal.log`, `manual/v3-counts-before.txt`, `manual/v3-backup-sha256.txt` |
| 5 | Tenant isolation, queued-job recovery, cancellation, result persistence, internal accounting across the upgrade | 15 | | `manual/` outputs of steps 1 to 6 |
| 6 | Backups verified by restore; recovery and rollback path on staging | 10, 11, 12, 16 | | `counts.source`, `counts.restored`, `counts.diff`, `backup-toc.txt`, rollback terminal log |
| 7 | Fixture smoke of import, workbook enrichment, auth, REST/SSE/MCP, audiences, destinations, outreach | 8, 9 | | `rehearse-smoke.log`, `sse.headers` |
| 7b | Live-provider validation (separately, only with authorisation) | not in this rehearsal | NOT RUN | list what remains open |
| 10 | Published images match the digests in the release notes (the one gap in the publishing criterion) | 5 | | `imagetools-*.txt` |

## Detail

### Checks from `reh` (copy the rows from `SUMMARY.md`)

| Check | Result | Note |
| --- | --- | --- |
| Host is Linux and confirmed disposable | | |
| Memory and disk | | |
| Checkout is the release commit | | |
| GHCR digest of each image matches the release notes (6 rows) | | |
| `docker compose config` accepts the pinned stack, no `:local` image | | |
| Pulled images carry the release digests (6 rows) | | |
| All services up, `migrate` exited 0 | | |
| `/healthz`, API version equals tag, UI shell | | |
| No public database, Redis or diagnostic ports (host) | | |
| External port scan: only 22 answered (`manual/external-port-scan.txt`) | | |
| First-admin setup and login | | |
| Demo seed read back | | |
| Auth refusals, REST, SSE ticket and stream, MCP token | | |
| Fixture smoke `RESULT:` line | | |
| Backup: counts, dump, TOC, checksum | | |
| Restore into an empty database: identical counts for all tables (number of tables: ) | | |
| `migrate` no-op on the restored database | | |
| In-place restore, admin login, demo workbook | | |

Restore wall time: `____` s for a dump of `____` MB. Rows in the largest table: `____`. (The data set is small; the
release notes do not claim restore times at scale.)

### v3.0.0 to v4.0.0 upgrade

| Item | Observed |
| --- | --- |
| v3.0.0 commit checked out (`8d2947dc686dcae96048ecdc3485a80551aa24d8` expected) | |
| Data created on v3: workspaces, leads, member account, workbooks, queued jobs (ids) | |
| Worker drain: `processing` count before stopping the worker, how long it took, polling output | |
| Dump, `.env` and `data/` copies and their checksums | |
| `docker compose config` before and after adding the two secrets (exit codes) | |
| `migrate` output: bridge, adopt, versions applied, jobs re-queued, tenant-less job failed with its reason | |
| `import-v3 --dry-run`, first run, second run (second inserted nothing?) | |
| Row counts before and after (differences and why) | |
| Go binaries refused the un-migrated database (if checked) | |
| `suppressnorm` dry run and run | |
| Cancelled run: job state | |
| Recovered run: job state, `executor`, result values, same after restart | |
| Tenant read-back (leads per workspace) | |
| Internal accounting (LLM usage per workspace) | |
| Member account: refusals on four routes with a foreign workspace | |
| Runtime-role isolation: unscoped and foreign counts per table | |
| Tables with `workspace_id` but no forced row-level security (informational, from the CI step) | |

### Rollback to v3.0.0

| Item | Observed |
| --- | --- |
| Steps followed (any deviation from [the documented procedure](../operations/release-rehearsals.md#roll-back-a-failed-upgrade)) | |
| Restore errors and how they were resolved | |
| v3.0.0 healthy after restore; admin login with the original password | |
| Data present: workspaces, leads, workbooks; queued runs queued again | |
| Data written after the backup is gone (expected) | |
| Wall time | |

## Findings

One row per surprise, failure or deviation. A finding is a result, not a reason to hide a step.

| # | Section | What happened | Severity (blocks release / fix docs / note) | Follow-up issue |
| --- | --- | --- | --- | --- |
| | | | | |

## Still open after this rehearsal

Tick what this run did **not** establish, so the #120 comment states it.

- [ ] Published arm64 images started and smoke-tested on an arm64 host
- [ ] Live-provider validation (search, email finder/verifier, LLM), SMTP/IMAP, CRM and ad-platform destinations
- [ ] Upgrade with a production-sized data set, or an installation that ran on v3.0.0's built-in development `SECRET_KEY`, or one with SQLite `leads.db`/`outreach.db`/`signals.db` rows
- [ ] Multi-host, failover or rolling-upgrade claims (none are made)
- [ ] Other: 

## Sign-off

Operator: `____`  Date: `____`  Release commit: `____`  Verdict for #120 criteria 3, 4, 5, 6, 7 (fixtures) and 10: `____`
