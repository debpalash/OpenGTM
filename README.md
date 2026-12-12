# OpenGTM

**An open-source, self-hosted alternative to Clay.** Turn a list of companies into researched accounts and outreach drafts. Check the source behind a claim before you use it.

[Watch the 28-second walkthrough](docs/assets/opengtm-outreach.mp4) · [Try the browser demo](#browser-demo) · [Self-host](#self-host-with-docker) · [Desktop and mobile](apps/native/README.md#downloads)

<a href="docs/assets/opengtm-60s.mp4">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/opengtm-workbench-preview.png">
    <img src="docs/assets/opengtm-tour.gif" alt="OpenGTM product tour with sample company records. Open the full one-minute video." width="100%">
  </picture>
</a>

## From a spreadsheet to a shortlist

- **Start with your list.** Import a CSV, including a [Clay export](apps/docs/src/content/docs/guides/sourcing.md#migrating-a-clay-export), and review the column mapping.
- **Fill the gaps.** Choose which providers to try and in what order. Preview the cost by column and test one row before running the whole workbook.
- **Check the research.** Open the cited page, edit the draft, then export the results or sync them to your CRM.

You run the database and control the keys. OpenGTM doesn't sell credits. Hosting, paid data sources and models can cost money; estimates don't cover every charge.

## Browser demo

Explore 100 companies and five sourced drafts from a saved snapshot. Choose **With drafts**, open a company and edit the introduction. **Copy example link** shares the original example, not your edits. No account, provider key or email delivery.

Run the demo from this checkout with Bun and Node.js 24:

```sh
cd apps/docs
bun install --frozen-lockfile
bun run dev
```

Open [localhost:4321/try/](http://localhost:4321/try/). You can also [clean a CSV](http://localhost:4321/tools/clean-company-list/) in your browser or [share a set of playbooks](http://localhost:4321/playbooks/) without sharing customer rows. To give others a public link, [host the demo on Cloudflare](apps/docs/README.md#cloudflare-demo).

## Self-host with Docker

For a fresh install, use Git, Docker Compose 2.24+ and about 4 GB of RAM. On Windows x64, the [desktop preview](apps/native/README.md#start-on-windows) can run locally with WSL 2 instead of Docker.

```sh
git clone https://github.com/debpalash/OpenGTM.git
cd OpenGTM
./scripts/install.sh
```

On Windows with Docker Desktop, replace the last command with `.\scripts\install.ps1` in PowerShell.

Open [localhost:3000/setup](http://localhost:3000/setup). Run `docker compose logs api-go` and enter the one-time setup token to create your admin account. There is no default password.

### Try one account from research to outreach

1. On **Overview**, install the **Global 100** demo. It opens a separate workspace.
2. Go to **Records → Companies → Amazon**. Read the brief and open its source.
3. Choose **Draft outreach**, edit the message and save the sequence. It starts with no recipients and sends nothing.

### Run it for a team

Use a [single Linux server with HTTPS](apps/docs/src/content/docs/getting-started/quickstart.md#server). Review the [production checklist](apps/docs/src/content/docs/self-hosting/production.md) and [backup and restore procedure](docs/operations/release-rehearsals.md#operator-procedures) before inviting your team. Don't expose an unconfigured workspace to the internet.

### Upgrade an existing Python installation

Coming from v3.0.0? [Follow the upgrade runbook](docs/operations/release-rehearsals.md#upgrade-from-v300). Back up first and keep the original `SECRET_KEY`. The migration is forward-only.

## Project

[Connect an AI agent via MCP](apps/docs/src/content/docs/integrations/mcp.md) · [Architecture](docs/architecture.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [AGPL-3.0](LICENSE)

Strategic sponsor: [Spicrawl](https://app.spicrawl.com/signup?utm_source=opengtm&utm_medium=github_readme&utm_campaign=strategic_sponsor&utm_content=signup)
