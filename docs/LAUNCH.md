# OpenGTM launch kit

Copy and assets for a public rollout of **v4.0.0** (Go runtime, released 2026-12-01)
and the **desktop and mobile 0.1.22 previews**. Every claim below was checked
against the code or the shipped compose file on `main`; the "Verified against"
column in [Claims check](#claims-check) says where. If a claim is not in that
table, do not add it to copy.

Retake screenshots and GIFs with `node scripts/screenshots/capture.mjs` against a
fresh, disposable local stack (the script header lists the prerequisites).

Anything that posts, emails or messages a person is **gated** under
[`gtm/RULES-OF-ENGAGEMENT.md`](../gtm/RULES-OF-ENGAGEMENT.md): the owner approves
and posts. Nothing in this file is for an agent to send.

## Positioning

**Category:** open-source, self-hostable Clay alternative.

**One line:** Source, enrich, research, and route leads on your infrastructure,
with your own keys and the estimated bill shown before every run.

**Launch wedge:** cost transparency and control, plus ownership. Show one
complete workflow and its spend estimate; do not lead with a feature-parity
checklist. OpenGTM is not a pixel-for-pixel Clay clone and the provider catalog
is still growing (the README says so; keep that sentence visible).

**Second wedge (new in 0.1.22):** the same workbench as a desktop app (Windows,
macOS, Linux) and a phone app, connected to a server you host. Lead with it only
as a *preview*, see [Desktop and mobile](#desktop-and-mobile-angle).

**Hosting:** you run the backend; there is no managed OpenGTM cloud. Say this
plainly, it is a selling point for the self-hosting audience and a necessary
expectation-setter for everyone else.

## Claims check

Use only the wording in the right-hand column.

| Earlier claim | Status | Use instead | Verified against |
| --- | --- | --- | --- |
| "shows the worst-case bill" | True, with wording care | "shows an estimated best-to-worst cost range for the next run" | `apps/web/src/pages/workbook-editor.tsx` (`Next run est: $best-$worst`), `apps/backend-go/internal/vendorcatalog/estimate.go` |
| "hard spend ceiling" | True once set; **default is unlimited** | "set a spend ceiling per workbook; paid calls that would exceed it are refused before they are made. The default is unlimited." | `source-engine-panel.tsx` ("Spend ceiling (USD, 0 = unlimited)"), `aicol/spend.go` (refused reservation means no call) |
| "`docker compose up` seeds a populated demo workbook" | **False** | "the demo workbook is opt-in: after `/setup`, run `docker compose --profile demo up seed-go`" | `docker-compose.yml` (`seed-go`, `profiles: ["demo"]`) |
| "zero-key demo" | True, with one exception | "the seeded workbook uses free providers that need no key; its HQ Location column is an AI column and stays empty until you add an LLM key" | `apps/backend-go/internal/demoseed/demo.go` (`WorkbookDescription`) |
| "Global 100 demo" | True | "**Overview, Install Global 100 demo**: 100 companies by revenue (Fortune Global 500, 2026), no key needed" | `global-demo-action.tsx`, `demoseed/global100.go`, `POST /api/workspaces/demo/global-100` |
| "`admin` / `admin` warning" | **False, remove** | "there is no default admin; the first admin is created at `/setup` with a one-time setup token from `docker compose logs api-go`" | `docker-compose.yml` header, `docs/go-port/runbooks/docker-compose.md` |
| "Postgres + worker + Redis included" | True | Compose also includes the Go API with embedded UI, scheduler, internal browser service and nginx | `docker-compose.yml` |
| "REST API, webhooks and MCP tools are not plan-gated" | True | OpenGTM has no plans or paid tiers. MCP *write* tools are off unless `MCP_WRITE_ENABLED=1` and the token holds the capability; say "read tools by default" | `apps/backend-go/internal/mcp`, [MCP guide](https://opengtm.palash.dev/integrations/mcp/) |
| Repo URL `github.com/debpalash/opengtm` | Wrong casing | `https://github.com/debpalash/OpenGTM` (as in the README) | `README.md` |
| "provenance per cell" | True | "click a filled cell to see which provider produced it" | `workbook-editor.tsx` (`ProvenanceCard`) |
| "CRM/Sheets/webhook outputs" | True, but see maturity | Activation integrations are labelled `beta`; no live-provider validation yet. Say "connectors (beta)" | `docs/releases/v4.0.0.md` ("No live-provider validation") |
| GitHub topic `fastapi`, missing `go` | Stale | Owner decision, see below | `gh repo view` |

### Known limitations to publish with the launch

Put these in the Show HN first comment; they are in the release notes
([v4.0.0](releases/v4.0.0.md)) and the README.

- Supported production shape is one host running Compose. Multi-host workers,
  HA Postgres/Redis and zero-downtime upgrades are not verified.
- Upgrades are forward-only; only v3.0.0 upgrades directly.
- No live-provider validation: release gates use fixtures and a provider
  simulator. Connectors report `beta`.
- Desktop and mobile are previews. Windows installer and Linux packages are
  unsigned; the Mac app is ad-hoc signed without notarization. The mobile apps
  have not been tested on a physical device.
- Public multi-tenant hosting is out of scope.

## Show HN

Gated: one shot, genuinely runnable, owner posts. Do not ask anyone to upvote or
comment; do not post from multiple accounts. Disclose that you are the author.

**Title**

> Show HN: OpenGTM – open-source, self-hosted Clay alternative

**Post**

> I built OpenGTM because enrichment tools make it easy to spend money without
> understanding the waterfall behind each cell.
>
> OpenGTM is a spreadsheet-shaped GTM workbench you host yourself. It sources
> companies, runs cost-ordered enrichment waterfalls, researches hard cells with
> cited, bounded AI agents, and sends results to CRMs, Sheets, or webhooks. Before
> a run it shows an estimated best-to-worst cost, and you can set a spend ceiling
> per workbook (default: unlimited).
>
> It is AGPL-3.0 and bring-your-own-keys. There are no plans or paid tiers: the
> REST API, webhooks and MCP server are all there. Agents can use it over MCP with
> read-only tokens by default.
>
> The backend is Go (v4.0.0 replaced the Python runtime) with PostgreSQL, Redis and
> an embedded React UI. `git clone`, `./scripts/install.sh`, open /setup. No
> provider key is needed to try it: **Overview, Install Global 100 demo** loads
> 100 companies you can explore, and an optional seeded workbook uses free
> providers only.
>
> There is also a desktop app and a phone app that connect to your server. Both
> are early previews (unsigned, mobile not tested on a physical device).
>
> Repo: https://github.com/debpalash/OpenGTM
>
> Limitations up front: one-host Compose is the supported shape, connectors are
> beta because nothing has been validated against live provider traffic yet, and
> it is not a feature-for-feature Clay clone. I would value feedback on the
> provider waterfall UX, the self-hosting path, and which integrations should be
> next.

**First comment (author):** the limitations list above, plus the exact
`install.sh` commands.

## Reddit

First post in any community is **gated** (enforcement is per-moderator and
unwritten): read the rules, disclose affiliation, no cross-posting the same link
from several accounts, never ask for votes anywhere. If your only activity there
is linking your own product it counts as spam; participate genuinely first.

### r/selfhosted

**Title:** I built an open-source, self-hosted alternative to Clay: Go, Postgres, Docker Compose

Lead with: one-host Compose stack (Postgres, Redis, Go API with embedded UI,
worker, scheduler, internal browser service, nginx); data and keys stay on your
machine; no default admin (setup token at first run); honest limitations; AGPL.
Do not claim a zero-config seeded demo; the demo is opt-in.

### GTM and sales communities

**Title:** I built an enrichment workbook that shows an estimated cost before it runs

Lead with: cost-ordered waterfalls, per-workbook spend ceiling, BYOK, click a cell
to see which provider filled it, CRM/Sheets/webhook connectors (beta). Do not
assume the audience knows Clay. Do not promise deliverability or reply rates.

## Product Hunt

Do not ask for upvotes, run a mass-message campaign, or offer incentives for
votes. You may invite people to look and give honest feedback. Wait for the first
wave to yield genuine feedback; never fabricate or lightly paraphrase quotes.

**Tagline:** Open-source GTM workspace you host yourself

**Description:** Build lead lists, enrich them through provider waterfalls,
research hard-to-find facts with cited AI agents, and send the results to your
stack. Self-hosted, bring-your-own-keys, with an estimated cost shown before each
run. Desktop and phone previews included.

**Gallery order:**

1. Social preview: the category and core promise.
2. Workbook GIF: the complete product loop.
3. Cost-control screenshot: the differentiated wedge.
4. Desktop window connected to a server (preview).
5. Login/self-host screenshot: ownership and trust.

## Desktop and mobile angle

What works today, from the README and `docs/releases` (describe as previews):

- **Desktop** (0.1.22): Windows x64 can run the whole backend on the same
  computer (needs WSL 2); macOS (arm64, x64) and Linux (`.deb`, AppImage,
  `.tar.gz`) connect to a server. One window per server. Quick chat, MCP config
  for Claude Code, Codex, Cursor and VS Code from **Settings, Agents**, encrypted
  backup and Compose import on Windows.
- **Mobile** (0.1.22): Android preview APK (development certificate), iOS
  Simulator ZIP, and an unsigned Xcode archive you sign yourself. Check accounts,
  edit outreach drafts, stay signed in, pair with a one-time code, drafts survive
  lost connectivity. Needs a v4.0.0 server over HTTPS.
- **Do not say** "App Store", "Play Store", "signed", "notarized", "tested on
  devices", or "works offline" (only drafts are kept offline).
- Mobile screenshots are Chromium at 390x844, not device captures. Label them so.

## Assets

All files are in `docs/assets/` and exist on `main`.

- `opengtm-social-preview.png`: 1280x640 launch card.
- `opengtm-demo.gif`, `opengtm-demo-light.gif`: product tour (sign-in, Companies,
  a company brief, the workbook and its budget).
- `opengtm-workbook.png`, `opengtm-cost-control.png`, `opengtm-source-engine.png`,
  `opengtm-workbench-preview.png` (each also has a `-light` variant).
- `opengtm-login.png`, `opengtm-chat.png`.
- `opengtm-records-preview.gif`, `opengtm-import-preview.gif`: README demos.
- `opengtm-desktop-connect.png`, `opengtm-desktop-workspace.png`,
  `opengtm-desktop-quick-chat.png`: desktop window (source build).
- `opengtm-mobile-connect.png`, `-sign-in.png`, `-companies.png`, `-company.png`,
  `-outreach.png`: phone-width web UI.

Everything is retaken by `scripts/screenshots/capture.mjs` from the built-in Global
100 demo and fictional CSV fixtures. No real prospect or customer data in media.

GitHub social preview is set in **Settings, General, Social preview** (owner
action): upload `opengtm-social-preview.png`.

## Rollout sequence

Owner-gated steps are marked (owner).

1. Verify a clean-machine install end to end and time first useful screen:
   `./scripts/install.sh`, open `/setup`, create the admin, then **Install Global
   100 demo**. Record the time.
2. (owner) Confirm the GitHub description. Today it is: "Open-source, self-hosted
   alternative to Clay.com for lead sourcing, enrichment waterfalls, AI research,
   buying signals, and outbound automation." It is accurate; no change needed.
3. (owner) Topics: replace the stale `fastapi` with `go`; consider adding `desktop-app`.
   Current topics are `clay-alternative`, `gtm`,
   `gtm-engineering`, `ai-agents`, `byok`, `fastapi`, `lead-enrichment`, `mcp`,
   `open-source`, `react`, `sales-automation`, `self-hosted`.
4. (owner) Upload the social preview image.
5. Releases already published: `v4.0.0` (Latest), `desktop-v0.1.22`,
   `mobile-v0.1.22`. Re-read their notes for accuracy before linking.
6. Redeploy the docs site (the live site is stale until a maintainer runs the
   manual "Docs site" workflow; see "Owner decisions needed").
7. (owner) Post Show HN; stay available to answer technical questions for the
   first day.
8. (owner) Adapt, not duplicate, for r/selfhosted and one GTM community.
9. Product Hunt after the first wave, only with genuine feedback to show.
10. Turn repeated questions into docs and link the exact answer.

## Outreach and data-handling guardrails for any launch-adjacent copy

From `gtm/RULES-OF-ENGAGEMENT.md` (binding):

- Never email, message or tag GitHub stargazers, issue authors or contributors.
- No promotional comments on other projects' issues; no LinkedIn or Discord
  automation; no sockpuppets, fake reviews, fake testimonials or purchased
  stars/upvotes.
- Do not quote a user, customer or "someone on HN" unless they said it and gave
  permission. There are no testimonials or customer logos to cite today.
- Cold email, if the owner ever sends any, is gated: US or UK-corporate only,
  CAN-SPAM/PECR requirements met, never Germany/Austria, never bulk from Google
  Workspace.

## Launch-day checks

- [ ] Fresh clone reaches the Global 100 demo with no undocumented step.
- [ ] README setup-token instructions work verbatim (`docker compose logs api-go | grep -i 'setup token'`).
- [ ] GIFs and screenshots match the tagged release.
- [ ] No real customer, prospect, or credential data appears in media.
- [ ] README links, docs-site links and issue templates (`bug_report`, `provider_request`) work.
- [ ] opengtm.palash.dev `desktop-mobile/*` pages return 200 (they 404 until the site is redeployed).
- [ ] Known limitations are visible in the post and the README.
- [ ] Someone is watching issues for the first 24 hours (Discussions are disabled on the repo).
- [ ] The author comment discloses affiliation and lists limitations.

## Owner decisions needed

1. **Launch date and time** (Show HN does best when the owner can respond for
   several hours; pick a weekday with a free day).
2. **Channels:** Show HN only, or also r/selfhosted, one GTM community, Product
   Hunt? Each is a one-shot first touch.
3. **Who posts** (must be the owner's real account, with affiliation disclosed).
4. **Redeploy the docs site:** the deploy workflow fails because the
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets are not
   available to it; add them, then run "Docs site" manually.
5. **GitHub settings:** swap the `fastapi` topic for `go`; upload the social
   preview; decide whether to enable Discussions.
6. **Preview framing:** are desktop and mobile in the headline or a second-line
   mention? (Recommended: second line, labelled preview.)
7. **Sponsor placement:** the README carries a Spicrawl "Strategic sponsor"
   block. Confirm it is disclosed as a sponsorship in any launch post that links
   the README.
8. **Spend-ceiling default:** the default is unlimited. Consider whether the
   launch copy, or a product default, should push people to set one.
