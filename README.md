# OpenGTM

**An open-source, self-hosted alternative to Clay.** Run your go-to-market workflow from prospecting to outreach.

[![Help OpenGTM win the OpenUI Buildathon. Upvote OpenGTM on the leaderboard.](docs/assets/buildathon.svg)](https://www.burnthechat.com/leaderboard/?project=861fb26b-50a7-4fc7-b121-cb6dfa8fa521)

<a href="https://raw.githubusercontent.com/debpalash/OpenGTM/main/docs/assets/opengtm-afterglow.mp4">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/afterglow.jpg">
    <img src="docs/assets/afterglow.webp" width="100%" alt="Watch OpenGTM map a CSV, compare companies, chart markets and check a source in the full Afterglow film.">
  </picture>
</a>

<p align="center">
  <a href="https://youtu.be/eWu3FDSttCQ"><b>▶ Watch teaser on YouTube</b></a> ·
  <a href="https://raw.githubusercontent.com/debpalash/OpenGTM/main/docs/assets/opengtm-afterglow-teaser.mp4">Teaser MP4 · 24s</a> ·
  <a href="https://raw.githubusercontent.com/debpalash/OpenGTM/main/docs/assets/opengtm-afterglow.mp4"><b>Full demo · 60s</b></a> ·
  <a href="#install-with-an-agent">Agent setup</a> · <a href="#self-host-with-docker">Self-host</a> ·
  <a href="apps/native/README.md#downloads">Desktop &amp; mobile</a>
</p>

## Install with an agent

Paste this into **Claude Code, Codex or another local coding agent** with Git and Docker running.

```text
Install the OpenGTM skill from https://github.com/debpalash/OpenGTM/tree/main/skills/opengtm
Use it to set up OpenGTM locally or connect my existing workspace, then list my workbooks.
```

You enter credentials privately. [See the skill](skills/opengtm/SKILL.md) · [MCP setup](apps/docs/src/content/docs/integrations/mcp.md)

<details>
<summary>Install just the skill from your terminal</summary>

```sh
npx -y skills add debpalash/OpenGTM --skill opengtm -y
```

In Claude Code, try `/opengtm Find Acme and show its sources`.

</details>

## From a list to a campaign

| | |
|---|---|
| **Source** | Map a CSV or [Clay export](apps/docs/src/content/docs/guides/sourcing.md#migrating-a-clay-export). |
| **Enrich** | Choose [providers](docs/web-providers.md), preview costs and test one row. Provider fees apply. |
| **Reach out** | Check citations, edit drafts and sync to your CRM. |

## Browser demo

100 companies, five drafts, no keys. Use Bun and Node.js 24, then open [localhost:4321/try/](http://localhost:4321/try/).

```sh
cd apps/docs
bun install --frozen-lockfile
bun run dev
```

## Self-host with Docker

Requires Docker Compose 2.24+ and 4 GB RAM.

```sh
git clone https://github.com/debpalash/OpenGTM.git
cd OpenGTM
./scripts/install.sh
```

On Windows, use `.\scripts\install.ps1`. Use the token from `docker compose logs api-go` to [set up](http://localhost:3000/setup) before public access.

[Production checklist](apps/docs/src/content/docs/self-hosting/production.md) · [Backups](docs/operations/release-rehearsals.md#operator-procedures) · [Upgrade from v3](docs/operations/release-rehearsals.md#upgrade-from-v300) · [MCP](apps/docs/src/content/docs/integrations/mcp.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [AGPL-3.0](LICENSE)

Strategic sponsor · [Spicrawl](https://app.spicrawl.com/signup?utm_source=opengtm&utm_medium=github_readme&utm_campaign=strategic_sponsor&utm_content=signup)
