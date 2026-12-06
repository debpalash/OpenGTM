# Playbooks: grow a business with OpenGTM

Six end-to-end recipes. Each one uses only features that exist in OpenGTM 4.0.0
and names the real screens. They are starting points, not guarantees: OpenGTM
finds and organizes data, it does not promise replies, deliverability or revenue.

| Playbook | For | Needs a paid key? |
| --- | --- | --- |
| [B2B SaaS outbound from an ICP](b2b-saas-outbound.md) | Founders and SDRs selling to companies | No to start; email lookups improve with a BYOK provider |
| [Agency: lead lists for each client](agency-client-lists.md) | Agencies and freelancers | No to start |
| [Local services from Google Maps](local-services-maps.md) | Plumbers, clinics, studios, anyone selling to local businesses | No for discovery; optional Google Maps or Scavio key |
| [Partnership and recruiting-agency sourcing](partnerships-and-recruiting.md) | Partnerships leads, recruiters, channel managers | No |
| [Buying-signal watchlist to your CRM](signal-watchlist-to-crm.md) | Sales teams with a target-account list | No for the watches; CRM token for delivery |
| [Let an AI agent work the workspace over MCP](mcp-agent.md) | Anyone running Claude Code, Codex, Cursor or similar | No (an LLM client of your own) |

## Before any recipe

1. **Install and sign in.** `./scripts/install.sh` (or the desktop app), open
   `/setup`, create the admin with the one-time setup token. There is no default
   admin. See the [README](../../../README.md#self-host-with-docker).
2. **Try it without keys.** On **Overview**, choose **Install Global 100 demo**
   (100 companies by revenue, no key needed). Remove it later with
   **Remove demo workspace**. Separately, an optional seeded workbook of free
   providers: `docker compose --profile demo up seed-go` after `/setup`.
3. **Keys are optional and per workspace.** Model keys go in **Settings, AI
   Providers**; data-provider keys in **Settings, Enrichment**; CRM and sequencer
   tokens in **Settings, Integrations**; SMTP in **Settings, Email**.
4. **Read the cost before you run.** In a workbook, the cost pill reads
   `Next run est: $best-$worst (N rows)` and `Budget: unlimited` until you set
   one. Open **Source Engine**, then the Budget tab, to set a **Spend ceiling
   (USD, 0 = unlimited)**. The default is unlimited, so set it before the first
   paid run. Free providers cost $0; a provider that publishes no price records
   0, which means unknown, not free.

## Zero-key and BYOK at a glance

| Kind | Examples | Notes |
| --- | --- | --- |
| Zero-key | `mailscout` (SMTP verify), `ddg_email`, `ddg_company`, `website_scraper`, `email_harvester`, `jsonld_firmographics`, `company_intel`, `crosslinked`, `decision_maker`, `social_finder`, `ats_hiring`, `jobspy`, `wikidata`, `gleif`, `sec_edgar` | Free, fetch public pages or open data; yield varies by target |
| BYOK | `hunter_io`, `apollo_io`, `snovio`, `prospeo`, `people_data_labs`, `google_maps`, `scavio_maps`, verifiers such as `neverbounce_verify` | Vendor prices apply; see the [provider list](https://opengtm.palash.dev/guides/providers/) |
| Needs an LLM key | AI Research, AI Formula, ICP Match and similar columns | The desktop app's local engine bundles a small local model; otherwise bring a model key |

## Compliance, for every playbook

This is a short engineering summary of `gtm/RULES-OF-ENGAGEMENT.md`, not legal
advice. You are responsible for how you use the data and the messages.

- **Public pages only.** Do not scrape behind a login or with fake or borrowed
  accounts. Do not set `LINKEDIN_LI_AT_COOKIE` or enable `staffspy`; that path
  uses a LinkedIn session and LinkedIn's terms forbid it. Do not automate LinkedIn
  actions in any way.
- **Respect each source's terms** and robots.txt; the registry lists sources, it
  does not grant permission to use them.
- **Business contact data is personal data** under GDPR and similar laws. Have a
  documented basis, tell people where you got their data (Art. 14 notice within a
  month or at first contact), and honor deletion and opt-out requests.
- **Cold email.** US: legal, opt-out regime (CAN-SPAM): accurate headers, honest
  subject, a physical postal address (set the `OUTREACH_FOOTER` workspace secret),
  a working opt-out honored within 10 business days. UK: corporate subscribers only
  (sole traders and ordinary partnerships need consent). Canada (CASL): consent
  first. **Do not cold-email Germany or Austria.** Sending is your decision and
  your liability.
- **No cold SMS, and no AI voice calls** to mobiles without prior written consent.
  OpenGTM does not send either.
- **Deliverability.** Do not run bulk cold email from a Google Workspace account;
  use a separate sending domain with SPF, DKIM and DMARC set up. OpenGTM adds a
  one-click unsubscribe link, suppression checks and a bounce/complaint circuit
  breaker to sequences; those do not replace the points above.
- **Drafts are not sends.** Review every draft; nothing here should send without a
  person approving the audience and the copy.
- **Do not use stargazer, contributor or issue-author lists** for outreach.
