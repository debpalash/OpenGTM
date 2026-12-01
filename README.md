<p align="center"><img src="apps/web/public/opengtm-mark-v8.svg" alt="OpenGTM mark" width="64" /></p>
<h1 align="center">OpenGTM</h1>
<p align="center">An open-source, self-hosted workspace for GTM teams and their agents.</p>
<p align="center">
  <a href="https://opengtm.palash.dev">Docs</a> ·
  <a href="#run-it">Install</a> ·
  <a href="https://github.com/debpalash/OpenGTM/releases">Releases</a> ·
  <a href="LICENSE">AGPL-3.0</a>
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

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/opengtm-workbench-preview-light.png" />
    <img src="docs/assets/opengtm-workbench-preview.png" alt="OpenGTM Companies workbench in the Global 100 demo workspace: a table of companies with their marks, domains, one-line descriptions and next action, beside the grouped workspace navigation" width="1120" />
  </picture>
</p>
<p align="center"><em>Companies workbench · source build from main · built-in Global 100 demo</em></p>

Give OpenGTM a market, a list, or a workbook. It finds companies and people,
enriches rows through cost-ordered provider waterfalls, researches hard questions
with cited agents, watches for buying intent, and sends qualified records to
the tools your team already uses. Your data stays on your infrastructure;
third-party calls use keys you choose. A zero-key demo is included.

[Configure Firecrawl search and Spicrawl research](docs/web-providers.md).

## See the workbench

The dashboard workbench runs on the native Go backend, with separate Companies
and People, shared record history, Clay/CSV import mapping, and compact workspace
navigation. Switch Light, Dark, System, and UI scale directly in the account menu.
These recordings use fictional companies and people imported from CSV. Build from
`main` for this dashboard; published release tags may contain an earlier UI. Every
image here is retaken from a running stack by `node scripts/screenshots/capture.mjs`.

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

## Run it

### Desktop and mobile previews

| Platform | Download | Where the backend runs |
| --- | --- | --- |
| Windows x64 | [Desktop installer](https://github.com/debpalash/OpenGTM/releases/tag/desktop-v0.1.21) | On this computer with WSL 2, or on an HTTPS server |
| macOS (Apple silicon) and Linux x64 | [Desktop archives](https://github.com/debpalash/OpenGTM/releases/tag/desktop-v0.1.21) | On an HTTPS server |
| Android | [Mobile preview](https://github.com/debpalash/OpenGTM/releases/tag/mobile-v0.1.21) | On an HTTPS server |
| iOS Simulator | [Simulator build for Xcode](https://github.com/debpalash/OpenGTM/releases/tag/mobile-v0.1.21) | On an HTTPS server |

Open the desktop app and choose **This computer** on Windows, enter a server URL, or install a backend on your Linux server over SSH. On mobile, enter the server URL and sign in. The release notes list signing details and SHA-256 checksums. See the [native app guide](apps/native/README.md) for installation, backups, and agent access.

Step-by-step install pages are on the docs site for [desktop](https://opengtm.palash.dev/desktop-mobile/install-desktop/) and [mobile](https://opengtm.palash.dev/desktop-mobile/install-mobile/). The [support matrices](https://opengtm.palash.dev/desktop-mobile/support/) list the devices, offline features, providers and backend versions that have been tested. To bring an existing Docker Compose installation into the Windows desktop app, see [Move a Compose installation into Desktop](https://opengtm.palash.dev/desktop-mobile/migrate-from-compose/).

<p align="center">
  <img src="docs/assets/opengtm-desktop-workspace.png" alt="OpenGTM desktop window connected to a server, showing the Companies table of the Global 100 demo workspace with the server address under the workspace name" width="820" />
</p>
<p align="center"><em>Desktop app window, source build from main, connected to a local test server</em></p>

<p align="center">
  <img src="docs/assets/opengtm-mobile-sign-in.png" alt="Sign-in form at phone width, naming the connected server above the username and password fields, with a Switch server button" width="220" />
  <img src="docs/assets/opengtm-mobile-companies.png" alt="Companies list at phone width with search, column and sort controls above company marks, names and domains" width="220" />
  <img src="docs/assets/opengtm-mobile-outreach.png" alt="Draft outreach at phone width: an initial email for Amazon with its subject and body prefilled from the saved company brief" width="220" />
</p>
<p align="center"><em>The mobile app's web UI in Chromium at a 390×844 phone viewport. These are not captures of a physical device.</em></p>

### Try one account from research to outreach

In a development build, choose **Overview → Install Global 100 demo**. Open **Amazon** from the company list and inspect its research source under **Outreach brief**. **Ask Assistant** prepares a question using the saved facts. You can edit it before asking your configured model.

As a workspace administrator, choose **Draft outreach** on the company, edit the message, and save. Use **Edit draft** to revise it later. The new sequence starts with zero recipients. Drafting works with the model and email sender disconnected. External agents can read the same record using **Copy company ID** and the workspace’s `get_company` MCP tool.

### Self-host with Docker

You need **Git, Docker with Compose v2, and roughly 4 GB of available RAM**.
No provider key is required to try the demo.

### On your laptop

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

Open **http://localhost:3000**. The first visit redirects to `/setup`: create the
admin account there. The setup form asks for a one-time setup token, which the
API prints once at startup (`docker compose logs api-go | grep -i 'setup token'`),
or set `SETUP_TOKEN` in `.env` before the first start. No default admin account
exists, and setup closes for good once an admin is created. The installer
generates database, runtime-role, signing and service-token secrets, then starts
the stack. It leaves an existing `.env` untouched.

### Low-memory install

The browser service (Chromium) is the heaviest part. Skip it with the lite
override: `docker compose -f docker-compose.yml -f docker-compose.lite.yml up -d --build`.
Measured idle after start, empty database: about 396 MiB across the default
stack's containers versus about 113 MiB in lite mode, and 2.43 GB versus 0.52 GB of
images. Lite mode cannot run lead collection jobs or page scraping (they fail with
a "browser service" error); everything else works. Numbers, caveats and the list
of what is unavailable are in the
[Docker guide](https://opengtm.palash.dev/self-hosting/docker/#low-memory-install).

### On a server

Use a reviewed Go tag or commit. The example starts from `main`; replace
`OPENGTM_REF` with your tested revision and record the resolved commit. Point a
domain at the host and provide a TLS reverse proxy such as Caddy. On Linux with
Git and Docker Compose:

```bash
OPENGTM_REF=main                 # replace with a tested Go tag or commit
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
[production checklist](https://opengtm.palash.dev/self-hosting/production/)
before inviting a team. Never expose port 3000 directly over the internet.

For a new release, fetch its tag, check it out and run `docker compose up -d --build`
(the `migrate` service applies schema changes before the API starts). Keep the existing
`.env` and Docker volumes when upgrading. The [Docker guide](https://opengtm.palash.dev/self-hosting/docker/)
explains the services and scaling.

### Upgrade an existing Python installation

A v3.0.0 installation upgrades directly to the Go runtime; no intermediate release and no Python are needed. The
upgrade is forward-only, so take and verify a database and data-directory backup first, keep the same `SECRET_KEY`
(workspace secrets are copied still encrypted), and stop the Python services (let the Python worker drain). Then, from the new release
checkout with the existing `.env` and volumes:

```bash
docker compose up -d postgres
docker compose run --rm migrate                      # bridges the v3.0.0 schema, then applies the Go migrations
docker compose run --rm -v /path/to/v3/data:/v3data:ro migrate import-v3 --data-dir /v3data --dry-run
docker compose run --rm -v /path/to/v3/data:/v3data:ro migrate import-v3 --data-dir /v3data
docker compose up -d --build
```

`import-v3` copies the SQLite stores (workspaces and members, workspace secrets, provider keys, chat history,
workbook functions, chat memories), never modifies them and can be re-run. Leads, outreach and signals of a default
install are in PostgreSQL and are upgraded in place by the migrator. If your v3.0.0 had `PG_LEAD_STORE` off, or
connected as a superuser, it kept them in `leads.db`/`outreach.db`/`signals.db`: `import-v3` then stops without
writing anything; move them with v3.0.0's `scripts/migrate_sqlite_to_pg.py` first (or pass `--skip-unmigrated` to
leave them behind).
Sign in with your existing v3.0.0 account. `scripts/release/rehearse-upgrade.sh` rehearses exactly this on a throwaway
v3.0.0 install. See the [migration guide](docs/go-port/runbooks/migrations.md) and the
[cutover runbook](docs/go-port/runbooks/15-cutover.md).

### Operate it

```bash
docker compose ps                         # service health
docker compose logs -f api-go worker-go   # follow requests and jobs
docker compose up -d --scale worker-go=4  # add capacity
docker compose down                       # stop without deleting data
```

### Build from source

Needs Go, [Bun](https://bun.sh) and a Postgres/Redis (`make up` starts the compose stack).
The web UI is embedded in the Go API binary, so one build gives one server:

```bash
make build   # web UI + bin/opengtm-{api,worker,mcp,scheduler,seed,migrate} + bin/suppressnorm
make run     # build, then start api + worker in the background (.run/*.pid, .run/*.log)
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

## What you can build

- **Workbooks:** import leads, add formulas, HTTP columns, enrichment waterfalls,
  AI research, and output columns. Estimated spend is shown before a run.
- **Live audiences:** segment records, watch hiring and buying signals, and
  trigger scheduled refreshes and automations.
- **Activation:** connect HubSpot, Salesforce, Slack, Sheets, Airtable,
  Instantly, Smartlead, webhooks, warehouses, or consent-gated ad audiences.
- **Agent access:** use the same workspace through REST, webhooks, and an
  auditable MCP server with scoped read/write capabilities.

Provider keys are optional at install. Add them under **Settings → API Keys**
when you're ready to use paid or authenticated providers.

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

See the [MCP guide](https://opengtm.palash.dev/integrations/mcp/) for token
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

OpenGTM covers the discover → enrich → segment → act → learn loop. It is not a
pixel-for-pixel Clay clone, and the provider catalog is still growing. Public
multi-tenant hosting needs additional egress, identity, custody, restore, and
security-review work beyond the supported team-controlled Compose deployment;
see the [parity roadmap](docs/plans/clay-suite-parity.md).

Issues, provider requests, docs fixes, and focused pull requests are welcome.
Start with [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under
[GNU AGPL-3.0](LICENSE); network use of modified versions carries source
availability obligations.
