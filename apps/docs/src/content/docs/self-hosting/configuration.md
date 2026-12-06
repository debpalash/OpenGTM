---
title: Configuration
description: Every environment variable, grouped, with defaults. Copy .env.example and change what you need.
sidebar:
  order: 2
---

Settings load from `.env` then `.env.local` (the latter wins) and from the
environment. Provider keys can also be set per workspace in
**Settings → AI Providers** and **Settings → Enrichment**, which override these values.

## Core

| Variable | Default | Meaning |
|---|---|---|
| `SECRET_KEY` | insecure default | JWT signing key. Boot fails on the default outside dev |
| `APP_ENV` | `dev` | `dev`, `test`, `local` tolerate the default key; anything else fails closed |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | 30 | Access-token TTL |
| `REFRESH_TOKEN_EXPIRE_MINUTES` | 20160 | Refresh-token TTL (14 days). Also how long a signed-in device stays signed in without being used |
| `REFRESH_TOKEN_REUSE_GRACE_SECONDS` | 60 | Each refresh replaces the refresh token. The replaced one still works for this long (0 to 600), for a second tab or a retry on a bad connection. Presented later, it revokes that device's session |
| `OPENGTM_SCIM_TOKEN_TTL_DAYS` | 90 | Workspace SCIM bearer-token TTL, clamped to 1-365 days |
| `API_ADDR` | `:8000` | Listen address of the Go API |
| `CORS_ORIGINS` | `*` | Allowed origins |
| `LOG_LEVEL` | `info` | Logging |
| `PORT` | 3000 | Host port for nginx in Compose |

## Database and tenancy

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | owner URL in Compose | Schema-owner connection for `migrate`; outside Compose, the connection each Go binary uses |
| `GO_DATABASE_URL` | runtime role URL in Compose | Compose: non-superuser connection for the Go services (built from the runtime user and password when unset) |
| `APP_DB_ROLE` | `yupcha_app` | Expected runtime role |
| `PG_LEAD_STORE` | on | Use the shared RLS-protected lead tables on PostgreSQL |
| `PG_RLS_REQUIRE_SAFE_ROLE` | on | Refuse to boot if the role bypasses RLS |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT` | `yupcha` / `yupcha` / `yupcha` / 5432 | Bundled Postgres container |
| `YUPCHA_RUNTIME_DB_USER`, `YUPCHA_RUNTIME_DB_PASSWORD` | `yupcha_runtime` | Runtime role provisioned by `migrate` |
| `REDIS_URL` | unset | `redis://redis:6379` in Compose; without it SSE sends heartbeats only |
| `GO_WORKER_CONCURRENCY` | 4 | Concurrent jobs per worker |
| `SCHEDULER_RECONCILE_SECONDS` | 60 | Recurring-job reconciliation interval (minimum 10) |
| `INTERNAL_SERVICE_TOKEN` | required | Service-to-service token (>= 32 chars) |
| `BROWSER_SERVICE_URL`, `BROWSER_SERVICE_TOKEN` | `http://browser:8090`, required | Internal browser service and its bearer token (>= 32 chars) |
| `GO_ALL_NATIVE` | `true` in Compose | Turns on every Go route/executor flag not set explicitly |

## Secrets and billing

| Variable | Default | Meaning |
|---|---|---|
| `SECRETS_MASTER_KEY` | derived from `SECRET_KEY` | Fernet key for per-workspace secrets |
| `SECRETS_PROVIDER` | `local` | `local` or `vault_transit` managed custody |
| `VAULT_ADDR`, `VAULT_TRANSIT_KEY` | | HTTPS Vault address and Transit key name |
| `VAULT_TOKEN`, `VAULT_TOKEN_FILE` | | Static token or Vault Agent token sink |
| `VAULT_NAMESPACE`, `VAULT_CACERT` | | Optional Enterprise namespace and private CA bundle |
| `BILLING_ENABLED` | off | Credit ledger and 402 gate; off means runs are never blocked |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | | Stripe top-ups |
| `OUTREACH_SEND_COST_USD`, `POLLER_*_COST_USD` | 0.0 | Platform-metered costs |

## First run

| Variable | Default | Meaning |
|---|---|---|
| `SETUP_TOKEN` | generated, logged once | Token required by first-run `/setup`; set it explicitly with more than one api-go replica |
| `SEED_ADMIN_USERNAME`, `SEED_ADMIN_PASSWORD` | `admin` / `admin` | Only with `--profile demo`: created by the `seed` service. Demo hosts only |
| `SEED_FORCE_RUN` | | Re-run the demo enrichment on next boot |

## LLM providers

`<PROVIDER>_API_KEY`, `<PROVIDER>_MODEL` and `<PROVIDER>_BASE_URL` for
`ANTHROPIC`, `CEREBRAS`, `GROQ`, `SAMBANOVA`, `NVIDIA`, `MISTRAL`,
`OPENROUTER`, `GITHUB_MODELS`, `SILICONFLOW`, `OPENAI`, plus `GOOGLE_AI_API_KEY`.
`LLM_DEFAULT_PROVIDER`, `YUPCHA_CLOUD`, `LLM_PROMPT_CACHE`,
`LLM_HTTP_TIMEOUT`, `CHAT_MAX_TOOL_ROUNDS`. See
[LLM providers](/guides/llm-providers/).

## Enrichment and destination keys

`HUNTER_API_KEY`, `APOLLO_API_KEY`, `SNOVIO_CLIENT_ID`, `SNOVIO_CLIENT_SECRET`,
`PROSPEO_API_KEY`, `PDL_API_KEY`, `ABSTRACT_API_KEY`, `DEBOUNCE_API_KEY`,
`NUMVERIFY_API_KEY`, `IPINFO_TOKEN`, `GOOGLE_MAPS_API_KEY`, `SCAVIO_API_KEY`,
`LEADMAGIC_API_KEY`, `ANYMAIL_FINDER_API_KEY`, `BOUNCER_API_KEY`,
`MILLIONVERIFIER_API_KEY`, `FINDYMAIL_API_KEY`, `CONTACTOUT_API_KEY`,
`TOMBA_API_KEY`, `TOMBA_SECRET_KEY`, `NEVERBOUNCE_API_KEY`, `EMAILABLE_API_KEY`,
`KICKBOX_API_KEY`, `ICYPEAS_API_KEY`, `DROPCONTACT_API_KEY`,
`BETTERCONTACT_API_KEY`, `THECOMPANIESAPI_API_KEY`,
`COMPANIES_HOUSE_API_KEY`, `DATA_GOV_IN_KEY`,
`SEC_EDGAR_USER_AGENT`, `STAFFSPY_ENABLED`, `STAFFSPY_SESSION_FILE`,
`GOOGLE_API_KEY`, `GOOGLE_CSE_ID`, `GOOGLE_PLACES_API_KEY`.

`HUBSPOT_TOKEN`, `SALESFORCE_INSTANCE_URL`, `SALESFORCE_ACCESS_TOKEN`,
`AIRTABLE_TOKEN`, `GOOGLE_SHEETS_TOKEN`, `INSTANTLY_API_KEY`,
`SMARTLEAD_API_KEY`, `HEYREACH_API_KEY`, `LEMLIST_API_KEY`,
`ATTIO_ACCESS_TOKEN`. See [Providers](/guides/providers/) and
[Outputs](/guides/outputs/).

`REACHER_ENABLED`, `REACHER_URL`, `REACHER_API_KEY`, `REACHER_TIMEOUT`,
`REACHER_BREAKER_THRESHOLD`, `REACHER_BREAKER_COOLDOWN`,
`REACHER_FROM_EMAIL`, `REACHER_HELLO_NAME`, `REACHER_PROXY_*`.

`SMTP_HOST`, `SMTP_PORT`, `SMTP_EMAIL`, `SMTP_PASSWORD`, `SMTP_FROM_NAME`,
`SMTP_MAX_PER_HOUR` (global fallback for outreach).

`PROXY_LIST`, `PROXY_MANAGER_URL` for scraping at scale.

## Workbook engine

| Variable | Default |
|---|---|
| `WORKBOOK_PROVIDER_WORKERS` | 8 |
| `WORKBOOK_PROVIDER_TIMEOUT` | 10 seconds |
| `RESEARCH_CELL_BUDGET_USD` | 0.05 |
| `RESEARCH_NATIVE_TOOLS` | off |
| `RESEARCH_VENDOR_COST` | off |

## Feature flags (all off by default)

| Flag | Enables |
|---|---|
| `AUTOMATIONS_ENABLED` | [Automations](/guides/automations/) |
| `AUTOMATIONS_ALLOW_LEGACY_OUTREACH` | `sequencer` / `send_email` actions |
| `INTENT_POLLER_ENABLED` | [Watches](/guides/signals/#watches-intent-poller) |
| `INGEST_API_ENABLED` | [Ingest API](/guides/ingest-api/) |
| `MCP_WRITE_ENABLED` | MCP write tools |
| `CRM_IMPORT_ENABLED` | `source.kind: crm_import` |
| `PEOPLE_SEARCH_SOURCE_ENABLED` | `source.kind: people_search` |
| `PROVENANCE_TRACKING_ENABLED` | Per-field provenance |
| `TECH_STACK_WEBSITE_FETCH_ENABLED` | `tech_stack` provider fetches (with `TECH_STACK_RESPECT_ROBOTS`, `TECH_STACK_INSECURE_TLS`) |
| `COMPANY_SIZE_HEURISTIC_ENABLED` | Keyless size inference |
| `SOURCE_RELIABILITY_RANKING`, `SOURCE_HEALTH_ENABLED`, `SOURCE_HEALTH_ENFORCE` | [Source reliability and health](/guides/sourcing/#reliability-and-health-opt-in) |

## Phone notifications and app links

Notifications are opt-in per device and off until a provider is configured. Set these on
the API **and** the worker (compose passes `.env` to both). The worker announces finished
and failed runs; the API announces drafts awaiting review. A value that is set but broken
stops both processes at startup with a message naming the variable.

| Variable | Default | Meaning |
|---|---|---|
| `PUSH_FCM_CREDENTIALS_FILE` | — | Path to the Firebase service-account JSON (Android, FCM HTTP v1). Mount the file into `api-go` and `worker-go` |
| `PUSH_FCM_CREDENTIALS_JSON` | — | The same JSON inline, on one line. Set only one of the two |
| `PUSH_APNS_KEY_FILE` | — | Path to the APNs auth key (`.p8`, iOS) |
| `PUSH_APNS_KEY` | — | The same key inline; `\n` stands for a newline. Set only one of the two |
| `PUSH_APNS_KEY_ID` | — | The key's 10-character id. Required with a key |
| `PUSH_APNS_TEAM_ID` | — | Your Apple developer team id. Required with a key |
| `PUSH_APNS_TOPIC` | `dev.opengtm.mobile` | The bundle id of the iOS app |
| `PUSH_APNS_SANDBOX` | `false` | `true` sends through `api.sandbox.push.apple.com` (development-signed builds) |

The credentials must be those of the Firebase project and Apple team the phone app was
built with: Google and Apple deliver only to an app that carries the matching
`google-services.json` and bundle id. A server therefore notifies phones running **your
own build** of the app. The API and worker must reach `fcm.googleapis.com`,
`oauth2.googleapis.com` and `api.push.apple.com` (HTTP/2) on port 443.

By default a notification says only "A run finished", "A run failed" or "A draft is ready
for review"; the name of the run or the draft's recipient is included only for a device
whose user turned on details. Delivery is best effort: a notification that cannot be sent
is logged and dropped, and the in-app notifications list remains the record.

To let https links to your server open in a phone app built for your domain, publish the
association files. The API serves them when set, and answers 404 otherwise.

| Variable | Default | Meaning |
|---|---|---|
| `APP_LINKS_ANDROID_SHA256_FINGERPRINTS` | — | SHA-256 fingerprint(s) of the APK signing certificate, comma separated (`keytool -list -v`). Enables `/.well-known/assetlinks.json` |
| `APP_LINKS_ANDROID_PACKAGE` | `dev.opengtm.mobile` | Android package name of the app |
| `APP_LINKS_IOS_APP_IDS` | — | `TEAMID.bundle.id`, comma separated. Enables `/.well-known/apple-app-site-association` |

Both files must be reachable at `https://<your domain>/.well-known/…` without a redirect;
the bundled nginx forwards them to the API.

## Limits and budgets

Automations: `AUTOMATIONS_MAX_RULES_PER_WS` (50),
`AUTOMATIONS_MAX_ACTIONS_PER_RULE` (10), `AUTOMATIONS_MAX_ROWS_PER_EVAL`
(500), `AUTOMATIONS_GLOBAL_DAILY_USD` (0), `AUTOMATIONS_WEBHOOK_DOMAIN_ALLOWLIST`.

Signals: `SIGNAL_SCAN_MAX_HOT_LEADS` (50), `SIGNAL_SCAN_MAX_WARM_LEADS` (30),
`SIGNAL_SCAN_MAX_LEADS_PER_WORKSPACE` (20), `SIGNAL_SCAN_GLOBAL_MAX_LEADS` (500).

Outreach: `OUTREACH_TICK_INTERVAL` (900), `OUTREACH_TICK_MAX_ENQUEUE` (200),
`OUTREACH_UNSUB_TTL_DAYS` (90), `OUTREACH_SOFT_BOUNCE_MAX` (3),
`OUTREACH_BOUNCE_PAUSE_RATE` (0.05), `OUTREACH_COMPLAINT_PAUSE_RATE` (0.003),
`OUTREACH_CIRCUIT_MIN_SENDS` (20), `OUTREACH_PUBLIC_BASE_URL`,
`OUTREACH_BOUNCE_WEBHOOK_SECRET`, `OUTREACH_INBOUND_POLL_ENABLED`,
`OUTREACH_INBOUND_POLL_INTERVAL` (900), `OUTREACH_INBOUND_MAX_FETCH` (100),
`OUTREACH_INBOUND_MAX_CONSECUTIVE_FAILURES` (10),
`OUTREACH_INBOUND_LOOKBACK_DAYS` (3).

Intent poller: `INTENT_POLLER_DEFAULT_INTERVAL` (`daily`),
`INTENT_POLLER_MAX_WATCHES_PER_WS` (200), `INTENT_POLLER_DAILY_POLL_BUDGET`
(0), `INTENT_POLLER_POLL_NOW_DAILY_QUOTA` (50),
`INTENT_POLLER_POLL_NOW_MIN_INTERVAL_SEC` (60),
`INTENT_POLLER_MAX_CONSECUTIVE_FAILURES` (12), `INTENT_POLLER_JOBSPY_MAX_JOBS`
(5), `INTENT_POLLER_FEED_MAX_ENTRIES` (100),
`INTENT_POLLER_JOB_CHANGE_MAX_CONTACTS_PER_POLL` (50),
`INTENT_POLLER_JOB_CHANGE_MAX_CONTACTS` (500),
`INTENT_POLLER_MAX_FIRES_PER_SIGNAL` (200), `INTENT_POLLER_BACKFILL` (off).

MCP: `MCP_REQUIRE_AUTH`, `MCP_TOKEN_TTL_DAYS` (90), `MCP_MAX_WRITES_PER_DAY`
(0), `OPENGTM_MCP_TOKEN`, `OPENGTM_MCP_SSE_HOST` (`127.0.0.1`). Chat:
`CHAT_REQUIRE_AUTH`.
