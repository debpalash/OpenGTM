# Changelog

All notable changes to OpenGTM are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[SemVer](https://semver.org/). Since 4.0.0, every `v*.*.*` tag publishes the
images `ghcr.io/debpalash/opengtm-{api,worker,mcp,migrate,scheduler,browser}`
(3.0.0 published the single Python image `ghcr.io/debpalash/opengtm`, which
later releases do not retag).

## [Unreleased]

## [4.2.0] - 2026-12-13

OpenGTM 4.2.0 includes the Go server and web app, [desktop preview 0.1.24][desktop-0.1.24]
and [mobile preview 0.1.24][mobile-0.1.24] from the same source revision.
[Watch the 28-second demo](https://github.com/debpalash/OpenGTM/blob/v4.2.0/docs/assets/opengtm-outreach.mp4)
or try **Overview → Demo → Install Global 100 demo** and open Amazon's outreach brief.

### Research and drafts

- **Assistant → Saved companies** works without an AI provider. Filter saved records by name, industry,
  location or hiring evidence. Review a source and edit one introduction at a time. A separate search
  can reuse your criteria. You decide when to start it.
- Company source links now match the displayed URL. Reopen a saved sequence and expand its description
  to see the saved company reference and source when available.
- The README and documentation homepage lead with a sample workflow. The
  [100-company benchmark](https://github.com/debpalash/OpenGTM/blob/v4.2.0/docs/benchmarks/gleif-100.md)
  reports 100 correct registry identifiers with full legal names and 93 with shortened names.

### Workbooks

- Preview sample companies before loading a workbook and resume it from Overview. Use **Skip to first row**
  to bypass column controls, Space to preview a record and **More → Shortcuts** for the keyboard guide.
- Edit inputs by keyboard, double-click or touch. Retry a failed save or discard it. The editor warns if
  it receives a changed value while you are typing.
- **Grid edits, paste and fill now save without queuing enrichment.** Existing results may need a refresh.
  Review the scope and estimate before starting a run. The API still supports reactive updates.
- Run review flags unpriced providers beside the start button. Budget controls cover tracked charges.
  An estimate may exclude charges from providers without a published price.

### Desktop and mobile previews

- Desktop setup explains the local and remote options, offers recovery after a failed connection
  and lets you forget recent servers. Update checks distinguish an unavailable feed from a current
  installation and offer platform-specific manual download instructions.
- Windows bundles local engine 0.1.8. The web changes also ship in the desktop and mobile shells.

### Upgrading from 4.1.0

Back up PostgreSQL, local data and `.env`. Keep your existing keys and upgrade the server before
the clients. There are no new database migrations. Let local jobs finish before updating Windows.
The Windows and Linux packages are unsigned. macOS builds are ad-hoc signed and unnotarized.
Sync mobile drafts before uninstalling an earlier Android preview because its signing certificate
differs. The iOS Simulator build runs with Xcode. A device build needs your own signing team.

## [4.1.0] - 2026-12-12

This release includes the Go server and web app, the [desktop preview 0.1.23][desktop-0.1.23]
and the [mobile preview 0.1.23][mobile-0.1.23]. All three use the same source revision.
[Watch the 60-second tour](https://github.com/debpalash/OpenGTM/blob/v4.1.0/docs/assets/opengtm-60s.mp4).

### Added

- Open a workbook with 25 sample companies in one click from a new workspace, or import your own CSV.
  Loading the sample needs no API key and starts no enrichment jobs.
- MCP clients can connect over Streamable HTTP at `/mcp` with `opengtm-mcp --http`.
  Four new read tools let agents search companies, list workbooks, check run status and estimate cost.
  The existing stdio and SSE transports remain available.
- The inbound mail poller now matches replies to sent messages. A reply stops further scheduled outreach
  to that contact. An out-of-office response defers the next step for at least three days, and an
  unsubscribe also adds the recipient and replying address to the workspace suppression list.
- The Go API now builds natively on Windows. The Windows desktop preview bundles local engine 0.1.7.
- Six [workflow guides](https://opengtm.palash.dev/guides/playbooks/) cover prospecting, agencies,
  local services, partnerships, buying signals and MCP agents.

### Changed

- A compact navigation rail and expandable controls simplify 20 workspace pages. The sidebar remembers
  your preferred layout. Data sources now appear in a searchable gallery with pinned filters.
- **Paid workbook runs** default to a $10 ceiling when the workbook has no explicit limit.
  Review the Cost tab before starting a run. Existing explicit limits still apply.
- The frontend CI job now checks 78 views for excess copy, duplicate controls, overflow, small mobile
  targets and broken watch states. The [UI audit](https://github.com/debpalash/OpenGTM/blob/v4.1.0/docs/audits/ui-ux-2026-12-12/README.md)
  includes screenshots and local performance measurements.

### Fixed

- Legacy lead search now queries the whole workspace before applying the result limit. CSV exports from
  the table use the same filters, up to 10,000 rows.
- Touching a workbook row checkbox no longer selects every row. Narrow screens keep selection controls
  and watch actions within reach. The workspace can open even when a theme or scale script fails to load.
- Drafts retain newer edits made in another tab. Changes to filters clear stale selections, and campaign
  actions respect the selected recipients.

### Security

- Go toolchain go1.27.5 and `golang.org/x/net` v0.64.0, which fix GO-2026-7037, -7038, -7039, -7049, -7051 and -7052
  (`net/http`, HTTP/2, `mime/multipart`, `encoding/json`).

### Upgrading from 4.0.0

- Back up PostgreSQL, `.env` and `data/`. Keep the same `SECRET_KEY`. Upgrade the server and workers
  together using the 4.1.0 images listed on the [release page][4.1.0]. This release adds no schema migrations.
- Set `DEFAULT_RUN_SPEND_CEILING_USD` on the API and workers to change the default ceiling.
  An explicit `0` allows unlimited spend by default. Missing or invalid values use $10.
- Upgrade the server before using the new clients so filtered exports match the table. The apps remain
  previews. The Android APK uses a new development certificate, so sync any drafts and uninstall the old
  preview first. The iOS device archive requires signing. See the preview downloads for platform instructions.

## [4.0.0] - 2026-12-01

Go runtime cutover, released together with the first desktop and mobile app previews. More than 2,300 commits
since v3.0.0 replace the Python application runtime with native Go services. This one entry covers every release
published from 2026-11-29 to 2026-12-01; the server release page carries the image digests. Release notes,
upgrade path and limitations: [`docs/releases/v4.0.0.md`](docs/releases/v4.0.0.md). Readiness evidence:
[#120](https://github.com/debpalash/OpenGTM/issues/120).

| Release | Tag | Commit | What it ships |
| --- | --- | --- | --- |
| Server 4.0.0 | [`v4.0.0`][4.0.0] | `e16360c` | Images `opengtm-{api,worker,mcp,migrate,scheduler,browser}` (linux/amd64, linux/arm64) |
| Desktop 0.1.22 (preview) | [`desktop-v0.1.22`][desktop-0.1.22] | `e16360c` | Windows x64, macOS arm64 and x64, Linux x64 (`.deb`, AppImage, `.tar.gz`) |
| Mobile 0.1.22 (preview) | [`mobile-v0.1.22`][mobile-0.1.22] | `e16360c` | Android APK and unsigned AAB, iOS Simulator build and unsigned Xcode archive |
| Desktop and mobile 0.1.21 (preview) | `desktop-v0.1.21`, `mobile-v0.1.21` | `c5f93d7` | Superseded by 0.1.22 |
| Desktop and mobile 0.1.20 (preview) | `desktop-v0.1.20`, `mobile-v0.1.20` | `a4557e0` | First previews; superseded by 0.1.22 |

The desktop and mobile apps keep their own version numbers and tags because installed desktop apps look for
`desktop-v*` releases to update themselves. The 0.1.22 features that talk to a server need v4.0.0 or later.

### Upgrading from 3.0.0
- Breaking: the Python API, worker and scheduler are gone, and so are their images. Follow
  [Upgrade an existing Python installation](README.md#upgrade-an-existing-python-installation): stop v3.0.0 and let
  its worker finish, back up the database, `.env` and `data/`, check out `v4.0.0`, add `INTERNAL_SERVICE_TOKEN` and
  `BROWSER_SERVICE_TOKEN` to `.env` (v3.0.0 had neither; Compose refuses to start without them), run `migrate`,
  then `migrate import-v3`, then start the stack. Keep the same `SECRET_KEY`.
- The upgrade is forward-only and needs every v3.0.0 writer stopped. There is no schema downgrade: rolling back
  means restoring the pre-upgrade backup and running v3.0.0.
- Only v3.0.0 (Alembic `3f4051627384`) and Alembic `e7b2c4d6f8a0` are accepted as starting points.

### Known limitations
- The supported shape is one host running the Compose stack. Workers on other hosts, PostgreSQL or Redis high
  availability, scheduler failover between hosts and rolling upgrades have not been verified.
- The release gates use fixtures and a provider simulator. No live provider, CRM, SMTP, ad-platform or LLM traffic
  was validated for this release; activation integrations report `beta` maturity until certified
  (`docs/operations/integration-certification.md`).
- The upgrade and restore drills ran on CI runners with small data sets, not on a staging copy of a production
  installation; migration time on a large database is unmeasured.
- `import-v3` does not copy fallback `leads.db`/`outreach.db`/`signals.db` files, `enrichment_cache.db` or
  `openmemory.db` (details under "Changed" below).
- linux/arm64: the fresh install and the fixture smoke tests pass on a native arm64 host; the upgrade and
  backup/restore drills run on linux/amd64 only.
- Desktop and mobile apps are previews without production signing: the Windows installer and the Linux packages
  are unsigned, the Mac ZIPs are ad-hoc signed without Apple notarization, and the iOS builds are unsigned.
  The update digest detects a damaged or mismatched download but does not prove who built it.
- Each Android preview APK is signed with its own development certificate, so an earlier preview must be
  uninstalled before installing the next one.
- Mobile notifications work only in apps built with the operator's own Firebase or APNs credentials; the
  published previews contain none.
- **This computer** (the local engine) ships in the Windows installer only. macOS and the published Linux
  downloads connect to a remote server; a self-built Linux package can include the engine (#210).
- `desktop-v0.1.21` was built before the Windows upgrade fix in #215; its installer cannot upgrade a 0.1.20
  installation. Use 0.1.22.

### Added
- Device sessions: every sign-in is a revocable session, listed in **Settings → Devices**, with rotating refresh
  tokens (schema 8, `docs/go-port/runbooks/device-sessions.md`).
- Phone apps: stay signed in across restarts, keep outreach drafts through lost connectivity with conflict review,
  open from `opengtm://` links, and opt-in notifications for apps built with the operator's own Firebase or APNs
  credentials (schema 9). A signed-out or revoked device is sent nothing.
- Device pairing: **Settings → Devices → Pair a phone** shows a one-time code and QR code; the phone claims it and
  gets a device session of its own once the computer approves (schema 10,
  `docs/go-port/runbooks/device-pairing.md`). Needs an HTTPS server the phone can reach.
- `opengtm engine import-server` moves a Compose installation's backup into a new Windows Desktop engine. Its
  scripted rehearsal has not completed a run.
- Native Go runtime (#115): API (with the web UI embedded), worker, scheduler, MCP server, `opengtm-migrate` and
  `opengtm-seed`. PostgreSQL with forced workspace row-level security owns the data and the durable job queue;
  Redis carries live progress. The Python browser service is kept for Playwright and browser-dependent scraping.
- `opengtm-migrate` (goose): applies the schema from an empty database, or adopts a database at Alembic revision
  `e7b2c4d6f8a0`, then applies Go migrations (ten in this release). Migrations are forward-only. See
  `docs/go-port/runbooks/migrations.md`.
- First-run setup: the first admin is created in the UI (`/setup`, `POST /auth/setup`) with a one-time setup token
  logged by `api-go`; there is no default admin account. Opt-in `demo` Compose profile seeds a demo workbook.
- Dashboard workbench with separate Companies and People, shared record history and Clay/CSV interchange (#127;
  schema 5 needs all writers stopped while migrating).
- Opt-in providers: Firecrawl search fallback (#118), Spicrawl markdown/PDF research (#119), Scavio Google Maps
  (#129), CompanyEnrich company and people research (#128), Keenable search source (#157) and `custom_openai`
  for self-hosted OpenAI-compatible servers (#161).
- Release rehearsal scripts (`scripts/release/rehearse-install.sh`, `rehearse-backup-restore.sh`,
  `rehearse-upgrade.sh`, `rehearse-smoke.sh`), the `Release rehearsals` workflow that runs them on pushes to `main`
  (linux/amd64, plus install and smoke on native linux/arm64, plus a no-push build of the release images), and
  the operator runbook `docs/operations/release-rehearsals.md`.
- CI: Playwright and axe accessibility gate for the web app (#155); a CLA bot (#133, #136, #145, #153).
- Workspace (web, desktop and mobile, #204): **Ask Assistant** on a company record prepares first-call questions
  from the saved company facts, with public sources and research dates when available; quick chat from the chat
  bubble shares its conversation and unsent text with full chat; **Draft outreach** on the company overview
  saves an editable opt-in sequence with zero recipients, and a draft changed elsewhere reports the conflict;
  **Connect a client** and **Copy company ID** give external agents an individually revocable MCP credential.

#### Desktop app (preview 0.1.20 to 0.1.22)
- Windows x64 installer with a bundled local engine (**This computer**: WSL 2 backend with the local model,
  database, worker and MCP service), tray access, CLI and MCP support (#203). Grounded company research also
  works offline on Windows with the bundled model (#204).
- Apple silicon and Linux x64 clients that connect to an existing HTTPS backend or install one on a Linux host
  over SSH (#203).
- Quick chat from the chat bubble, the Workspace menu or the tray, plus an optional **Global quick chat
  shortcut** (**Ctrl+Shift+Space**, **⌘⇧Space** on macOS) (#204).
- **Settings → Devices** lists and revokes signed-in devices and pairs a phone with a one-time code (#217, #219).
- Intel Mac ZIP, Linux `.deb` and AppImage downloads, and in-app updates for the Windows installer and the
  AppImage, checked against the SHA-512 digest in `latest.yml` or `latest-linux.yml` (#209).
- Local engine on Linux x64 and arm64 through Docker or Podman, for builds that include the engine archive
  (#210).
- `opengtm engine import-server` (see above, #213).

#### Mobile app (preview 0.1.20 to 0.1.22)
- Android 7.0+ and iOS clients for a reachable HTTPS deployment (#203): a release-mode preview APK, an unsigned
  App Bundle, an iOS Simulator build and, since 0.1.21, an unsigned Xcode archive for maintainers to sign (#208).
- Stay signed in across restarts; sign out or revoke the phone from **Settings → Devices** (#214, #217).
- Pair with a computer using a one-time code in place of a password (#219).
- Outreach drafts are kept on the phone through lost connectivity, with conflicting changes shown for review
  (#212).
- `opengtm://` links open the matching screen; opt-in notifications (#218).
- Quick chat, grounded company research and editable outreach drafts from the web workspace (#204).

### Changed
- `docker compose up` starts the Go stack: postgres, redis, a one-shot `migrate`, `api-go`, `worker-go`,
  `scheduler-go`, the internal `browser` service and nginx. Release images are named
  `opengtm-{api,worker,mcp,migrate,scheduler,browser}`.
- The Go services and the browser service refuse to start without `SECRET_KEY`, `INTERNAL_SERVICE_TOKEN` and
  `BROWSER_SERVICE_TOKEN`; `scripts/install.sh` generates them. `OUTREACH_PUBLIC_BASE_URL` must be https unless
  `APP_ENV` is a development value.
- Retired flags: the `GO_EXECUTOR_*`, `GO_*_ROUTES_ENABLED`, `GO_SCHEDULER_ENABLED`, `COPILOT_GO_ENABLED` family and
  the worker's `PY_WORKER_*` settings no longer have any effect (a leftover `false` is ignored with a warning).
  See `docs/go-port/runbooks/15-cutover.md`.
- Python installations: `opengtm-migrate` upgrades a v3.0.0 database (Alembic `3f4051627384`) directly: it applies the
  eight intervening Alembic revisions' DDL and the job-queue steps in one transaction, stamps `e7b2c4d6f8a0`
  and continues. `opengtm-migrate import-v3 --data-dir DIR [--dry-run]` copies the SQLite stores (workspaces and
  members, workspace secrets, provider keys, chat history, workbook functions, chat memories); use the same
  `SECRET_KEY`. A default v3.0.0 install keeps leads, outreach and signals in PostgreSQL, so the bridge upgrades them
  in place; `import-v3` stops before writing anything if a fallback `leads.db`, `outreach.db` or `signals.db` holds
  rows (override with `--skip-unmigrated`). `enrichment_cache.db` and `openmemory.db`
  are not imported and are listed with row counts. Any other Alembic revision is refused. Runbook:
  `docs/go-port/runbooks/migrations.md`; rehearsal: `scripts/release/rehearse-upgrade.sh`.
- Toolchain go1.27.4 and `golang.org/x/net` v0.62.0. The patched HTML tokenizer keeps the first of duplicated
  attributes, as browsers do (#158).
- Email verification: `angi.com` is no longer treated as disposable (#130); negative MX lookups are retried after
  one minute (#143).
- Replaced the docs homepage's synthetic product examples with a restrained, real-workspace presentation and
  direct laptop/server install paths; updated the quickstart with generated credentials, a pinned GHCR image, and
  loopback-plus-TLS server setup; rewrote homepage and introduction copy around self-hosted lead sourcing, spend
  limits, and provider data boundaries.
- README, launch kit and docs landing page images are retaken from the current UI by
  `scripts/screenshots/capture.mjs`, with first desktop and mobile screenshots (#216).
- Desktop and mobile: since 0.1.21 every artifact is built by the `Native app previews` workflow, which stages a
  draft pre-release with `SHA256SUMS.txt` per `desktop-v*` or `mobile-v*` tag (#208). The 0.1.20 Windows
  installer and Android packages were built on a developer machine. The Windows installer is named `OpenGTM-<version>-Windows-x64.exe`.
- Desktop: local engine components are version 0.1.6; an existing **This computer** workspace is upgraded in place
  when the engine is idle.

### Security
- Supply chain (#158): govulncheck, CodeQL and gitleaks workflows; every GitHub Action pinned by commit SHA; ten
  reachable vulnerabilities fixed by upgrading `golang.org/x/net` and the Go toolchain.
- Egress (#165): an allow-listed host (`EGRESS_ALLOW_HOSTS`, `CUSTOM_OPENAI_BASE_URL`) can no longer resolve to a
  cloud metadata or link-local address; the checked address is the one dialled.
- Spreadsheet formulas are neutralized in lead CSV exports (#100) and pushed Sheets values are stored as text (#101).
- `SECURITY.md` lists supported versions: 3.x gets security-only fixes for 90 days after v4.0.0 is published (#164).
- Closed the verification gaps of audit #114, including a fix for a provider miss aborting MCP `enrich_company`
  (#160).

### Removed
- The Python API, worker and scheduler runtime, and the Python fallback and canary routing flags (#115). Only the
  browser service remains in Python.
- The GPL-3.0 `holehe` email provider (#137).
- The unauthenticated `FILES_API_MODE=legacy` files API.

### Fixed
- Release notes now use the lowercase, pullable GHCR image name, and the drafted release lists each image's digest.
- The Go images are built with the go1.27.4 toolchain `go.mod` names. The Dockerfile had stayed on
  `golang:1.27.3`, whose `net/http` has GO-2026-6859; the rehearsals now fail when the two pins differ.
- `docker compose --profile mcp up` starts the MCP SSE server. The service binds `0.0.0.0` inside the Compose
  network, which the binary refused without `OPENGTM_MCP_SSE_ALLOW_NONLOOPBACK`, so the container kept restarting.
  It still has no published port and requires a workspace token.
- `GET /health`, `GET /api` and the MCP `initialize` response report the release version (they still said `3.0.0`).
- Desktop: the Windows installer completes an upgrade from 0.1.20. It removes the unused Capacitor files whose long
  paths stopped the old uninstaller, and a silent install exits with code 2 instead of waiting on a message box
  when the old uninstaller fails (#215).
- Desktop: stopping the local engine ends every process of each service, so the browser service's port is free and
  browser features work after a restart; a readiness probe that hits a port nothing listens on yet no longer aborts
  the engine start (#221).

## [3.0.0] - 2026-09-24

First public release: workbooks, enrichment waterfalls, agentic research/chat,
outputs, outreach, signals, automations, workspace-scoped RLS, MCP, the n8n
node and Chrome extension. The items below were completed for this release.

### Added
- `POST /api/leads/verify-email`, `POST /api/leads/score` and
  `POST /api/leads/tech-stack`: single-record utilities that reuse the MCP
  tool paths, so scripts and the n8n node no longer need a workbook.
- Documentation site (`apps/docs`, Astro 7.3 + Starlight) published at
  https://opengtm.palash.dev, including a generated REST API reference.
- `scripts/export_openapi.py` keeps `apps/docs/openapi/openapi.json` in sync
  with the FastAPI app; CI fails when it drifts.
- Release tooling under `scripts/release/`: a preflight checker and a
  public-snapshot builder that strips maintainer-only paths.
- Tag-driven release workflow (GHCR multi-arch image + draft GitHub release),
  manual docs deploy workflow, Dependabot, and CODEOWNERS.
- A workspace-scoped attention center at `/notifications` with critical failed
  tasks/workbooks and urgent unread high-intent signals, plus a live header
  preview and severity filters.

### Changed
- `uv.lock` and `bun.lock` are now tracked for reproducible installs.
- Maintainer-only planning documents moved under `docs/internal/`.
- Theme selection moved from the top toolbar to the sidebar footer, including
  the collapsed and mobile sidebar menus.
- The standalone **New chat** sidebar link is now an icon on the Chat row.
  It opens an inline prompt; submitting the prompt drafts a new conversation
  without sending it. The icon remains available in the collapsed sidebar.
- Simplified the README into a quick local path and a version-pinned, TLS-ready
  server path; installers prepare a writable bind-mounted data directory.

### Fixed
- Protected deep links now retain query parameters and fragments through sign-in,
  including chat drafts.
- Populated website, email and other typed lead-field cells can be edited by
  double-clicking the cell while retaining their formatted links and badges.
- Docker builds include the docs workspace manifest needed for the frozen Bun
  workspace install.
- The n8n node now calls endpoints that exist (`/api/collect`, `/api/lead` +
  `/api/leads/bulk-enrich`, the new utilities above); five of its seven
  operations previously returned 404.

### Removed
- The legacy document-download pipeline (Scribd, torrent-index and archive
  resolvers, the `/api/queue` router, the `/ws` queue socket, the
  `download_link` job and the Downloads page). It predated the GTM product
  and had no place in a public release.
- Lead exports and scraped fixture snapshots under `data/` are no longer
  tracked; they are regenerated locally and ignored.
- Private submodule pointers (`packages/proxy-manager`, `data_collector`);
  both integrations remain optional and degrade to no-ops when absent.

[Unreleased]: https://github.com/debpalash/OpenGTM/compare/v4.2.0...main
[4.2.0]: https://github.com/debpalash/OpenGTM/releases/tag/v4.2.0
[desktop-0.1.24]: https://github.com/debpalash/OpenGTM/releases/tag/desktop-v0.1.24
[mobile-0.1.24]: https://github.com/debpalash/OpenGTM/releases/tag/mobile-v0.1.24
[4.1.0]: https://github.com/debpalash/OpenGTM/releases/tag/v4.1.0
[desktop-0.1.23]: https://github.com/debpalash/OpenGTM/releases/tag/desktop-v0.1.23
[mobile-0.1.23]: https://github.com/debpalash/OpenGTM/releases/tag/mobile-v0.1.23
[4.0.0]: https://github.com/debpalash/OpenGTM/releases/tag/v4.0.0
[desktop-0.1.22]: https://github.com/debpalash/OpenGTM/releases/tag/desktop-v0.1.22
[mobile-0.1.22]: https://github.com/debpalash/OpenGTM/releases/tag/mobile-v0.1.22
[3.0.0]: https://github.com/debpalash/OpenGTM/releases/tag/v3.0.0
