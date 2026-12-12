<p align="center"><img src="apps/web/public/opengtm-mark-v8.svg" alt="OpenGTM mark" width="64" /></p>
<h1 align="center">OpenGTM</h1>
<p align="center"><strong>Research accounts. Keep the evidence.</strong><br />Open-source, self-hosted lead enrichment and outreach with your own provider keys.</p>
<p align="center">
  <a href="#try-the-browser-tools"><strong>Try the browser tools</strong></a> ·
  <a href="#get-started">Get started</a> ·
  <a href="#try-one-account-from-research-to-outreach">Try a draft</a> ·
  <a href="#hosting">Hosting</a> ·
  <a href="https://opengtm.palash.dev">Docs</a> ·
  <a href="https://github.com/debpalash/OpenGTM/releases">Releases</a> ·
  <a href="LICENSE">AGPL-3.0</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/opengtm-desktop-workspace.png" />
    <img src="docs/assets/opengtm-tour.gif" alt="A phone-sized browser shows a daily watch and a funding signal for Northwind Logistics. On desktop, the user opens the company’s research brief and personalizes an email draft." width="960" />
  </picture>
</p>
<p align="center">
  <a href="docs/assets/opengtm-outreach.mp4"><strong>Funding signal to personal draft · 28s</strong></a>
  &nbsp;·&nbsp;
  <a href="docs/assets/opengtm-watch.mp4">Mobile watch · 19s</a>
  &nbsp;·&nbsp;
  <a href="docs/assets/opengtm-60s.mp4">Full tour · 60s</a><br />
  <sub>Web app demos with sample data. No email was sent. <a href="apps/web/e2e/tour/README.md">Replay the desktop demo locally</a></sub>
</p>

<p align="center">
  <a href="https://github.com/debpalash/OpenGTM/releases?q=OpenGTM+Desktop&amp;expanded=true"><strong>Download for Windows, macOS and Linux</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/debpalash/OpenGTM/releases?q=OpenGTM+Mobile&amp;expanded=true"><strong>Android and iOS Simulator previews</strong></a>
</p>

<table align="center">
  <tr>
    <td align="center" valign="middle">
      <sub><strong>Strategic sponsor</strong></sub><br />
      <a href="https://app.spicrawl.com/signup?utm_source=opengtm&amp;utm_medium=github_readme&amp;utm_campaign=strategic_sponsor&amp;utm_content=logo">
        <img src="docs/assets/spicrawl-sponsor.svg" alt="Spicrawl" width="168" />
      </a><br />
      <sub>Recommended by OpenGTM</sub>
    </td>
    <td valign="middle">
      <strong>Live web data for your AI agents.</strong><br />
      Scrape pages, automate browsers, and batch URLs into clean Markdown or JSON.<br />
      <code>API</code> &nbsp; <code>CLI</code> &nbsp; <code>MCP</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <a href="https://app.spicrawl.com/signup?utm_source=opengtm&amp;utm_medium=github_readme&amp;utm_campaign=strategic_sponsor&amp;utm_content=signup"><strong>Get 1,000 free credits →</strong></a> &nbsp;·&nbsp;
      <a href="https://spicrawl.com/pricing?utm_source=opengtm&amp;utm_medium=github_readme&amp;utm_campaign=strategic_sponsor">Pricing</a><br />
      <sub>Every month · Free during beta · No credit card</sub>
    </td>
  </tr>
</table>

## Try the browser tools

No database or provider keys required. From a checkout with [Bun](https://bun.sh):

```bash
cd apps/docs
bun install --frozen-lockfile
bun run dev
```

- [Research demo](http://localhost:4321/try/) — inspect a company source, edit an example introduction and copy it. Sharing the example link excludes edits.
- [CSV cleaner](http://localhost:4321/tools/clean-company-list/) — normalize website domains, flag duplicates and download a report. Processing stays in your browser.
- [Playbooks](http://localhost:4321/playbooks/) — inspect provider order, download a recipe or open it in your own OpenGTM workspace.

## Get started

**First visit** — open the separate **Global 100 demo** from Overview for populated research. To explore the grid, choose **Load sample workbook**. This loads 25 company names and websites without starting enrichment. Choose **Review run** to inspect the estimate.

| Goal | Start here |
| --- | --- |
| Work with your own list | Import a CSV, review the matching columns and choose which fields to enrich. |
| Research companies | [Configure web providers](docs/web-providers.md) for live research. Check citations and provider costs before using a result. |
| Write a first draft without credentials | [Open the Global 100 demo](#try-one-account-from-research-to-outreach), review a source and save an editable introduction. |

### Choose an installation

- **One person on Windows:** [install the desktop app](#desktop-app) and choose **This computer**. The backend runs on your computer.
- **Try it on a laptop (Windows, macOS or Linux):** [run the backend with Docker](#on-your-laptop), then open it in your browser.
- **A team:** [run the backend with Docker on a Linux server](#on-a-server). Then connect with a browser, the [desktop app](#desktop-app) or the [mobile app](#mobile-app).

## Desktop app

The same workbench as the web app, in its own window. On Windows it can also run the whole backend on your computer.

<p align="center">
  <img src="docs/assets/opengtm-desktop-workspace.png" alt="OpenGTM desktop window connected to a server, showing the Companies table of the Global 100 demo workspace with the server address under the workspace name" width="1000" />
</p>
<p align="center"><em>Desktop app, source build, connected to a local test server · built-in Global 100 demo</em></p>

| Your computer | Download from the newest [desktop-v preview](https://github.com/debpalash/OpenGTM/releases?q=OpenGTM+Desktop&expanded=true) | Where the backend runs |
| --- | --- | --- |
| Windows x64 | Setup executable | **This computer** (needs WSL 2), or a server |
| Mac, Apple silicon or Intel | `macOS-arm64` or `macOS-x64` ZIP | A server |
| Linux x64 | `.deb`, AppImage or `.tar.gz` | A server |

- **This computer (Windows).** One installer brings the API, worker, scheduler, MCP server, PostgreSQL, Redis, the browser service and a small local model. No Docker or separate database. Closing the window leaves jobs running.
- **Several connections.** Open a window per server, each with its own sign-in.
- **Quick chat.** Ask the workspace assistant about the record in front of you, with an optional global shortcut.
- **Agents.** Copy MCP configuration for Claude Code, Codex, Cursor or VS Code from **Settings → Agents**. The Windows installer includes the CLI.
- **Your data (Windows).** Encrypted backup and restore of the local workspace, and an import from an existing Docker Compose installation.
- **Updates.** The Windows installer and the AppImage offer newer releases from the Workspace menu.

<p align="center">
  <img src="docs/assets/opengtm-desktop-quick-chat.png" alt="Quick chat panel over the Companies table in the desktop window, linked to the Amazon record and holding a question about it" width="49%" />
  <img src="docs/assets/opengtm-desktop-connect.png" alt="Desktop connection picker titled Open a workspace, with This computer, Install on a server via SSH, and a Connect to a server field holding an example HTTPS address" width="49%" />
</p>
<p align="center"><em>Quick chat, and the connection picker on Windows</em></p>

These are previews. The Windows installer and Linux packages are unsigned, and the Mac app is ad-hoc signed without Apple notarization. The local model is suited to short answers over saved facts; web research, enrichment and sending email need a network and your provider keys. A Linux build made from source with the engine archive can [run the local engine with Docker or Podman](apps/native/README.md#run-the-local-engine-on-linux); the Linux downloads do not include it.

Guides: [install](apps/docs/src/content/docs/desktop-mobile/install-desktop.md) · [support matrices](apps/docs/src/content/docs/desktop-mobile/support.md) · [native app guide](apps/native/README.md)

## Mobile app

Check accounts and edit outreach drafts from your phone. The app connects to your OpenGTM server over HTTPS; it needs v4.0.0 or later.

<p align="center">
  <img src="docs/assets/opengtm-mobile-connect.png" alt="Connection picker at phone width with a Connect to a server field holding an example HTTPS address" width="160" />
  <img src="docs/assets/opengtm-mobile-sign-in.png" alt="Sign-in form at phone width, naming the connected server above the username and password fields, with a Switch server button" width="160" />
  <img src="docs/assets/opengtm-mobile-companies.png" alt="Companies list at phone width with search, column and sort controls above company marks, names and domains" width="160" />
  <img src="docs/assets/opengtm-mobile-company.png" alt="Amazon company record at phone width with Ask Assistant, Find contacts, Draft outreach and collapsed sections" width="160" />
  <img src="docs/assets/opengtm-mobile-outreach.png" alt="Draft outreach at phone width: an initial email for Amazon with its subject and body prefilled from the saved company brief" width="160" />
</p>
<p align="center"><em>The mobile app's web UI in Chromium at a 390×844 phone viewport. These are not captures of a physical device.</em></p>

| Platform | Download from the newest [mobile-v preview](https://github.com/debpalash/OpenGTM/releases?q=OpenGTM+Mobile&expanded=true) | How to install |
| --- | --- | --- |
| Android 7.0+ | Preview APK | Open it on the phone. It is signed with a development certificate. |
| iOS Simulator | Simulator ZIP | Run it with Xcode on a Mac. |
| iPhone and iPad | Unsigned Xcode archive | Sign and export it with your own Apple team. |

- **Stay signed in**, and review or revoke every signed-in device in **Settings → Devices**.
- **[Pair with your computer](apps/native/README.md#pair-a-phone-with-a-computer)** using a one-time code in place of a password.
- **Keep drafts when the connection drops**, and review conflicting edits. Other actions need a connection.
- **Open `opengtm://` links** directly on the matching screen.
- **[Notifications](apps/native/README.md#phone-notifications)** are available in apps you build with your own Firebase or APNs credentials.

The mobile apps have not been tested on physical devices. See the [install guide](apps/docs/src/content/docs/desktop-mobile/install-mobile.md) and [support matrices](apps/docs/src/content/docs/desktop-mobile/support.md).

## Hosting

You run the backend; there is no managed OpenGTM cloud. Provider keys are optional, and a zero-key demo is included.

| Option | Good for | You need |
| --- | --- | --- |
| [This computer](#desktop-app) | One person on Windows | The desktop installer and WSL 2 |
| [Docker on a laptop](#on-your-laptop) | Trying it, development | Git, Docker Compose v2, about 4 GB of free RAM |
| [Docker on a server](#on-a-server) | A team, with desktop and phone clients | A Linux host, a domain and a TLS reverse proxy |
| [Install over SSH](#install-over-ssh-from-the-desktop-app) | A server set up from the desktop app | A Linux host running Docker |
| [Lite mode](#low-memory-install) | Small machines | Docker; no browser-based scraping |

The supported production setup is one host that runs the Compose stack, for a team you control. If you already run OpenGTM with Docker Compose, you can [move that installation into the Windows desktop app](apps/docs/src/content/docs/desktop-mobile/migrate-from-compose.md).

### Self-host with Docker

You need **Git, Docker with Compose v2, and about 4 GB of free RAM**.
No provider key is required to try the demo.

| Your computer | Install first |
| --- | --- |
| Windows | [Git for Windows](https://git-scm.com/downloads) and [Docker Desktop](https://docs.docker.com/desktop/). Use PowerShell for the commands. |
| macOS | Git (for example from the Xcode Command Line Tools) and [Docker Desktop](https://docs.docker.com/desktop/) |
| Linux | Git, and [Docker Engine](https://docs.docker.com/engine/install/) with the Compose v2 plugin |

#### On your laptop

macOS or Linux:

```bash
git clone https://github.com/debpalash/OpenGTM.git
cd OpenGTM
./scripts/install.sh
```

Windows PowerShell with Docker Desktop:

```powershell
git clone https://github.com/debpalash/OpenGTM.git
Set-Location OpenGTM
.\scripts\install.ps1
```

If PowerShell does not allow the script to run, use
`powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1` instead.

Open **http://localhost:3000**. The first visit opens `/setup`, where you create
the admin account. The setup form asks for a one-time setup token. The API
prints this token once at startup. To find it:

- macOS or Linux: `docker compose logs api-go | grep -i 'setup token'`
- Windows PowerShell: `docker compose logs api-go | Select-String 'setup token'`

You can also set `SETUP_TOKEN` in `.env` before the first start. There is no
default admin account. After the first admin is created, setup is closed
permanently. The installer generates the database, runtime-role, signing and
service-token secrets, then starts the stack. It does not change an existing `.env`.

#### On a server

This example pins [OpenGTM 4.1.0](https://github.com/debpalash/OpenGTM/releases/tag/v4.1.0). Record the
resolved commit. Point a domain at the host and provide a TLS reverse proxy such as Caddy.
On Linux with Git and Docker Compose:

```bash
OPENGTM_REF=v4.1.0               # a published tag; see https://github.com/debpalash/OpenGTM/releases
git clone https://github.com/debpalash/OpenGTM.git
cd OpenGTM
git checkout "$OPENGTM_REF"
git rev-parse HEAD               # record this revision for rollback
./scripts/install.sh --no-start
DOMAIN=gtm.example.com                 # replace with your domain
cat >> .env <<EOF
APP_ENV=production
PORT=127.0.0.1:3000
CORS_ORIGINS=https://$DOMAIN
EOF
docker compose up -d --build
```

For Caddy, a site block is enough once DNS points at the server and ports 80/443
are open:

```caddyfile
gtm.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Open `https://gtm.example.com/setup` and create the admin account (setup token: `docker compose logs api-go | grep -i 'setup token'`). Replace
the example domain in both commands and Caddy config. The installer-generated
secrets satisfy production startup checks; `PORT=127.0.0.1:3000` keeps the
bundled HTTP listener private. PostgreSQL, Redis, and the API bind to loopback
or the internal Compose network. Set up backups and review the
[production checklist](apps/docs/src/content/docs/self-hosting/production.md)
before inviting a team. Never expose port 3000 directly over the internet.

For a new release, fetch its tag, check it out and run `docker compose up -d --build`
(the `migrate` service applies schema changes before the API starts). Keep the existing
`.env` and Docker volumes when upgrading. The [Docker guide](apps/docs/src/content/docs/self-hosting/docker.md)
explains the services and scaling.

#### Install over SSH from the desktop app

Choose **Workspace → New connection window → Install on a server via SSH**. Enter the host, your SSH credentials and the workspace's HTTPS address, compare the host fingerprint, and approve. The app transfers the backend sources, writes the configuration, starts Docker Compose (with Caddy, or behind your own proxy) and opens the workspace. The host needs Bash, Git, curl, Docker with Compose v2 and internet access. The SSH transport is tested against a mock server; an installation on a real host has no automated check. Full steps: [native app guide](apps/native/README.md#install-a-linux-server-from-desktop).

#### Low-memory install

The browser service (Chromium) is the heaviest part. Skip it with the lite
override: `docker compose -f docker-compose.yml -f docker-compose.lite.yml up -d --build`.
Measured idle after start, empty database: about 396 MiB across the default
stack's containers versus about 113 MiB in lite mode, and 2.43 GB versus 0.52 GB of
images. Lite mode cannot run lead collection jobs or page scraping (they fail with
a "browser service" error); everything else works. Numbers, caveats and the list
of what is unavailable are in the
[Docker guide](apps/docs/src/content/docs/self-hosting/docker.md#low-memory-install).

### Upgrade an existing Python installation

A v3.0.0 installation upgrades directly to v4.0.0 (the Go runtime); no intermediate release and no Python are
needed. The upgrade is forward-only: there is no schema downgrade, and rolling back means restoring the backup and
running v3.0.0 again ([procedure](docs/operations/release-rehearsals.md#roll-back-a-failed-upgrade)). Keep the same
`SECRET_KEY` (workspace secrets are copied still encrypted). Run every step from the existing installation
directory, so the Compose project and its volumes stay the same.

```bash
# 1. Still on v3.0.0: stop intake, let the Python worker finish, stop everything, back up.
docker compose stop api scheduler
docker compose exec -T postgres psql -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" \
  -Atc "SELECT count(*) FROM jobs WHERE status = 'processing'"   # repeat until 0, then:
docker compose stop worker
docker compose exec -T postgres pg_dump -U "${POSTGRES_USER:-yupcha}" -d "${POSTGRES_DB:-yupcha}" -Fc > opengtm-v3.0.0.dump
docker compose exec -T postgres pg_restore --list < opengtm-v3.0.0.dump | head   # the archive must list tables
cp .env opengtm-v3.0.0.env && cp -a data opengtm-v3.0.0-data                   # SECRET_KEY and the SQLite stores
docker compose down                                                           # keeps the volumes

# 2. Switch the checkout to v4.0.0 and add the two secrets the Go stack requires and v3.0.0 did not have.
git fetch origin tag v4.0.0 && git checkout v4.0.0
printf 'INTERNAL_SERVICE_TOKEN=%s\nBROWSER_SERVICE_TOKEN=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" >> .env

# 3. Migrate the database, then copy the SQLite stores.
docker compose up -d postgres
docker compose run --rm migrate                      # bridges the v3.0.0 schema, then applies the Go migrations
docker compose run --rm -v "$PWD/data:/v3data:ro" migrate import-v3 --data-dir /v3data --dry-run
docker compose run --rm -v "$PWD/data:/v3data:ro" migrate import-v3 --data-dir /v3data

# 4. Start the Go stack and normalise the suppression list once.
docker compose up -d --build --remove-orphans
docker compose run --rm --entrypoint /suppressnorm worker-go --dry-run   # then again without --dry-run
```

A job the Python worker was still running when it stopped goes back to the queue and is run by the Go worker; a
queued job with no workspace is marked failed with the reason. The Go API and worker refuse to start until
`migrate` has run. If your `.env` was not written by v3.0.0's installer, Compose names any other variable it
requires (`SECRET_KEY`, `POSTGRES_PASSWORD`, `YUPCHA_RUNTIME_DB_PASSWORD`): set the first two to the values v3.0.0
ran with.

`import-v3` copies the SQLite stores (workspaces and members, workspace secrets, provider keys, chat history,
workbook functions, chat memories), never modifies them and can be re-run. Leads, outreach and signals of a default
install are in PostgreSQL and are upgraded in place by the migrator. If your v3.0.0 had `PG_LEAD_STORE` off, or
connected as a superuser, it kept them in `leads.db`/`outreach.db`/`signals.db`: `import-v3` then stops without
writing anything; move them with v3.0.0's `scripts/migrate_sqlite_to_pg.py` first (or pass `--skip-unmigrated` to
leave them behind).
Sign in with your existing v3.0.0 account. `scripts/release/rehearse-upgrade.sh` rehearses steps 3 and 4, and the
`.env` requirement of step 2, on a throwaway v3.0.0 install with queued work ([what it checks](docs/operations/release-rehearsals.md#rehearse-upgradesh));
rehearse on a copy of your own installation before upgrading production. See the
[4.0.0 release notes](docs/releases/v4.0.0.md) for the limitations, the
[migration guide](docs/go-port/runbooks/migrations.md) and the [cutover runbook](docs/go-port/runbooks/15-cutover.md).

### Operate it

```bash
docker compose ps                         # service health
docker compose logs -f api-go worker-go   # follow requests and jobs
docker compose up -d --scale worker-go=4  # add capacity
docker compose down                       # stop without deleting data
```

### Build from source

You need Go, [Bun](https://bun.sh), GNU Make, Bash, and PostgreSQL and Redis
(`make up` starts them with the Compose stack). The web UI is embedded in the Go
API binary, so one build gives one server. `make run`, `make dev` and `make kill`
use Linux `/proc` and `setsid`, so run them on Linux. On Windows, use WSL 2.

```bash
make build   # web UI + bin/opengtm-{api,worker,mcp,scheduler,seed,migrate} + bin/suppressnorm
make run     # build, then start api + worker + scheduler in the background (.run/*.pid, .run/*.log)
make dev     # Vite dev server for apps/web (VITE_API_TARGET, default http://127.0.0.1:3000)
make kill    # stop whatever make run / make dev started
make up      # docker compose up -d --build
make down    # docker compose down
make test    # go vet + go test, web lint + build
```

`make run` uses the environment of the shell (`DATABASE_URL`, `SECRET_KEY`, ...); set `SERVE_UI=false` to
serve the API only.

For a non-Docker install, `make migrate` needs an owner-privileged `DATABASE_URL`. Runtime-role
provisioning is optional and disabled by default; see the [Go migration runbook](docs/go-port/runbooks/migrations.md#schema-migrations-go-runner)
for the provisioning variables and the runtime connection setup before starting the app processes.

## See the workbench

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/opengtm-workbench-preview-light.png" />
    <img src="docs/assets/opengtm-workbench-preview.png" alt="OpenGTM Companies workbench in the Global 100 demo workspace: a table of companies with their marks, domains, one-line descriptions and next action, beside the grouped workspace navigation" width="1120" />
  </picture>
</p>
<p align="center"><em>Companies workbench · v4.0.0 and later · built-in Global 100 demo</em></p>

The dashboard workbench runs on the native Go backend, with separate Companies
and People, shared record history, Clay/CSV import mapping, and compact workspace
navigation. Switch Light, Dark, System, and UI scale directly in the account menu.
These recordings use fictional companies and people imported from CSV. The dashboard
ships in v4.0.0 and later; v3.0.0 has the earlier UI. Every image here is retaken from
a running stack by `node scripts/screenshots/capture.mjs`.

<details open>
<summary><strong>Companies, People and connected employment</strong> · 11-second demo</summary>

Inspect shared company facts, see its people, and follow a person's employment
history without leaving the workbench.

![Demo of the company inspector, connected people and employment history](docs/assets/opengtm-records-preview.gif)

[Open the static dashboard screenshot](docs/assets/opengtm-workbench-preview.png).

</details>

<details open>
<summary><strong>Import a Clay table</strong> · 11-second demo</summary>

Map source columns, check the row preview, and import into the record library.
The preview keeps import and enrichment as separate actions.

![Demo of CSV upload, column mapping, row review and a confirmed import](docs/assets/opengtm-import-preview.gif)

[Open the static dashboard screenshot](docs/assets/opengtm-workbench-preview.png).

</details>

## Try one account from research to outreach

The video uses a fictional Northwind account. Try the same steps with a saved brief in the Global 100 demo. You need workspace administrator access on v4.0.0 or later. No model, email connection or API key is required.

1. Open **Overview**, select **Demo** (**⋯** in earlier versions) and choose **Install Global 100 demo**. Open **Amazon** in **Companies**.
2. Expand **Outreach brief**. Check the source and pick one detail that matters to the recipient.
3. Choose **Draft outreach**. Rewrite the subject around that detail and end with one concrete question.
4. Choose **Save draft sequence**. The draft has zero recipients. Use **Edit draft** to revise it later.

You can also open **Assistant → Saved companies** and search for **Amazon**. Check the saved facts and source, then open **Draft outreach**. This search works without a model and only reads your workspace. With a configured model, **Ask Assistant** prepares an editable question from the saved facts. External agents can read the same record using **Copy company ID** and the workspace’s `get_company` MCP tool.

Before enriching your own list, check the names. In our [100-company registry test](docs/benchmarks/gleif-100.md), seven shortened names returned a different legal entity.

## What you can build

- **Workbooks:** import leads, add formulas, HTTP columns, enrichment waterfalls,
  AI research, and output columns. Estimated spend is shown before a run.
- **Live audiences:** segment records, watch hiring and buying signals, and
  trigger scheduled refreshes and automations.
- **Activation:** connect HubSpot, Salesforce, Slack, Sheets, Airtable,
  Instantly, Smartlead, webhooks, warehouses, or consent-gated ad audiences.
- **Agent access:** use the same workspace through REST, webhooks, and an
  auditable MCP server with scoped read/write capabilities.

Provider keys are optional at install. When you want to use paid or
authenticated providers, add model keys under **Settings → AI Providers** and
data provider keys under **Settings → Enrichment**.

## Connect an AI agent

Create a workspace token from an admin session, then give your MCP client a
read-only token first. The Go MCP server runs over stdio in a one-off container:

```json
{
  "mcpServers": {
    "opengtm": {
      "command": "docker",
      "args": [
        "compose", "-f", "/absolute/path/to/OpenGTM/docker-compose.yml",
        "--profile", "mcp", "run", "--rm", "-T", "--no-deps", "-e", "OPENGTM_MCP_TOKEN",
        "mcp", "stdio"
      ],
      "env": { "OPENGTM_MCP_TOKEN": "YOUR_WORKSPACE_TOKEN" }
    }
  }
}
```

See the [MCP guide](apps/docs/src/content/docs/integrations/mcp.md) for token
creation, Codex/Claude/Pi/OpenCode setup, HTTP transport, and safe write scopes.

## How it fits together

```text
browser / REST / MCP
         │
         ▼
nginx ──► Go API (api-go, embedded web UI) ──► PostgreSQL + forced workspace RLS
              │                                     │
              ├──► Redis progress                   └──► durable job queue
              │                                              │
              │                    Go worker + Go scheduler ◄┘
              │                              │
              └──────────► browser service (internal: Playwright, scrapers; no DB, no secrets)
                                             │
                           providers / web / CRM / warehouse / ads
```

`apps/backend-go` owns the backend (API, worker, scheduler, MCP server, migrations), `apps/web` the React
UI, `apps/browser-service` the internal browser/scraper service (the only Python, called only by Go), and
`apps/docs` the documentation. Read the [architecture guide](docs/architecture.md) for tenancy and failure
behavior.

## Backend

The backend is Go: APIs, enrichment orchestration, durable job workers and scheduling, with pooled HTTP
clients, bounded concurrency, provider rate limits, cancellation and batched writes. Python remains only
inside the internal browser service (Playwright Chromium and scraper libraries), which has no database
access and no secrets. Optional Rust acceleration may follow where profiling and end-to-end benchmarks
show a benefit. See the [port notes](docs/go-port/) and
[release readiness](https://github.com/debpalash/OpenGTM/issues/120).

## Scope and contribution

OpenGTM covers the discover → enrich → segment → act → learn loop. It is not an
exact copy of Clay, and the list of providers is still growing. The supported
deployment is a Compose stack for a team you control. Public multi-tenant hosting
needs more work on network egress, identity, data custody, restore, and security
review. See the [parity roadmap](docs/plans/clay-suite-parity.md).

Issues, provider requests, docs fixes, and focused pull requests are welcome.
Start with [CONTRIBUTING.md](CONTRIBUTING.md). For interface changes, see the
[UI audit and clutter checks](docs/audits/ui-ux-2026-12-12/README.md).

OpenGTM is licensed under
[GNU AGPL-3.0](LICENSE). If you modify OpenGTM and let others use it over a
network, the license requires you to offer them the source code of your version.
