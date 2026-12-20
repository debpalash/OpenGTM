---
title: Enrichment providers (BYOK)
description: Every built-in provider, its key, its free tier, and how to add one with a YAML manifest.
sidebar:
  order: 2
---

Providers fill fields. Most are free and keyless; the paid ones use your own
API key at the vendor's direct price. Keys go in **Settings → Enrichment** (data providers) or **Settings → AI Providers** (models)
(encrypted per workspace), or in `.env`.

## Paid, bring-your-own-key

| Provider id | Fills | Key | Free tier | List price |
|---|---|---|---|---|
| `hunter_io` | email | `HUNTER_API_KEY` | 25 lookups/month | $0.04 |
| `apollo_io` | email, phone, contact person and title, LinkedIn, company size | `APOLLO_API_KEY` | 50 credits/month | $0.03 |
| `snovio` | email, contact person and title | `SNOVIO_CLIENT_ID` + `SNOVIO_CLIENT_SECRET` | 50 credits/month | $0.03 |
| `prospeo` | email, email verify | `PROSPEO_API_KEY` | 75 credits/month | $0.02 |
| `people_data_labs` | person and company data | `PDL_API_KEY` | 100 matches/month | $0.03 |
| `abstract_api` | email verify | `ABSTRACT_API_KEY` | 100/month | $0.01 |
| `debounce` | email verify | `DEBOUNCE_API_KEY` | 100 verifications | $0.008 |
| `numverify` | phone verify, carrier, line type | `NUMVERIFY_API_KEY` | 100/month | $0.005 |
| `ipinfo` | company from IP/domain, org, location, ASN | `IPINFO_TOKEN` | 50,000 requests/month | free tier |
| `google_maps` | phone, address for local businesses | `GOOGLE_MAPS_API_KEY` | $200/month credit | $0.005 |
| `scavio_maps` | phone, address, category, rating for local businesses ([Scavio](https://scavio.dev/google-maps-api)) | `SCAVIO_API_KEY` | 50 credits on signup | $0.0043 (1 credit) |
| `leadmagic_email` | email | `LEADMAGIC_API_KEY` | | $0.05 |
| `leadmagic_company` | company size, description | `LEADMAGIC_API_KEY` | | $0.05 |
| `leadmagic_mobile` | mobile phone | `LEADMAGIC_API_KEY` | | $0.05 (0 if not found) |
| `prospeo_mobile` | mobile phone | `PROSPEO_API_KEY` | | $0.10 |
| `anymail_finder_email` | email ([docs](https://anymailfinder.com/email-finder-api/docs/find-person-email)) | `ANYMAIL_FINDER_API_KEY` | | plan-dependent |
| `anymail_finder_verify` | email verify | `ANYMAIL_FINDER_API_KEY` | | plan-dependent |
| `bouncer_verify` | email verify ([docs](https://docs.usebouncer.com/api-reference/real-time/verify-email)) | `BOUNCER_API_KEY` | | volume-tiered |
| `millionverifier_verify` | email verify ([docs](https://developer.millionverifier.com/)) | `MILLIONVERIFIER_API_KEY` | | plan-dependent |
| `findymail_email` | email ([docs](https://app.findymail.com/docs/)) | `FINDYMAIL_API_KEY` | | plan-dependent (1 credit) |
| `findymail_phone` | phone, US numbers only | `FINDYMAIL_API_KEY` | | plan-dependent (10 credits) |
| `findymail_linkedin` | LinkedIn URL from an email | `FINDYMAIL_API_KEY` | | plan-dependent (1 credit) |
| `contactout_email` | work email from a LinkedIn URL ([docs](https://api.contactout.com/)) | `CONTACTOUT_API_KEY` | | plan-dependent (1 email credit) |
| `contactout_phone` | phone from a LinkedIn URL | `CONTACTOUT_API_KEY` | | plan-dependent (1 phone credit) |
| `tomba_email_finder` | email ([docs](https://docs.tomba.io/openapi.md)) | `TOMBA_API_KEY` and `TOMBA_SECRET_KEY` | | plan-dependent |
| `tomba_verify` | email verify | `TOMBA_API_KEY` and `TOMBA_SECRET_KEY` | | plan-dependent |
| `neverbounce_verify` | email verify ([docs](https://developers.neverbounce.com/)) | `NEVERBOUNCE_API_KEY` | | volume-tiered |
| `emailable_verify` | email verify ([docs](https://emailable.com/docs/api)) | `EMAILABLE_API_KEY` | | volume-tiered |
| `kickbox_verify` | email verify ([docs](https://docs.kickbox.com/)) | `KICKBOX_API_KEY` | | volume-tiered |
| `icypeas_email` | email, asynchronous ([docs](https://api-doc.icypeas.com/)) | `ICYPEAS_API_KEY` | | plan-dependent |
| `dropcontact_email` | email, asynchronous ([docs](https://developer.dropcontact.com/en/reference/)) | `DROPCONTACT_API_KEY` | | plan-dependent |
| `bettercontact_email` | email, asynchronous ([docs](https://doc.bettercontact.rocks/)) | `BETTERCONTACT_API_KEY` | | plan-dependent |
| `bettercontact_phone` | phone, asynchronous | `BETTERCONTACT_API_KEY` | | plan-dependent |
| `thecompaniesapi_company` | company size, description ([docs](https://www.thecompaniesapi.com/api/authentication)) | `THECOMPANIESAPI_API_KEY` | | plan-dependent |
| `companies_house` | UK register firmographics | `COMPANIES_HOUSE_API_KEY` | free | $0 |
| `mca_registry` | India MCA register | `DATA_GOV_IN_KEY` | free | $0 |

The `leadmagic_*`, `prospeo_mobile`, `anymail_finder_*`, `bouncer_verify`,
`millionverifier_verify`, `findymail_*` and `contactout_*` rows are
[declarative YAML manifests](#adding-a-provider-with-a-yaml-manifest). Where the
vendor does not publish a per-call price, the cost is recorded as 0, which
means unknown, not free. The three verifiers translate the vendor's result
words to `valid`, `invalid`, `catch_all`, `risky` or `unknown` before they
are stored.

When an Email Verify column explicitly selects a declarative verifier whose
per-call price is unknown, the run stops with `provider_price_unknown` before
calling it.
An operator can provide a manifest with a positive `cost_per_lookup` estimate
for their plan through `OPENGTM_CONNECTOR_MANIFESTS_DIR`; see
[Provider manifests](/guides/provider-manifests/). Vendor billing can differ
from the estimate.

The `tomba_*`, `neverbounce_verify`, `emailable_verify`, `kickbox_verify`,
`icypeas_email`, `dropcontact_email`, `bettercontact_*` and
`thecompaniesapi_company` rows are manifests too. The Tomba ones need two
credentials (a key and a secret, two Settings cards). `icypeas_email`,
`dropcontact_email` and `bettercontact_*` are asynchronous: they submit a
lookup and poll for the result, for up to 90 to 120 seconds. They run under
their own `poll.max_total` budget, not the workspace `provider_timeout`, so
they work with default settings. Each lookup holds one of the 8 provider
workers while it polls, so put them last in a waterfall (see
[Provider manifests](/guides/provider-manifests/)).

## Free and keyless

| Provider id | Fills |
|---|---|
| `mailscout` | SMTP email verification (built in) |
| `ddg_email`, `ddg_company` | email, website, phone, description via search |
| `email_harvester`, `website_scraper`, `deep_scraper` | emails, phones, socials, description scraped from the company site |
| `jsonld_firmographics` | schema.org firmographics |
| `company_intel` | funding, news, size |
| `local_business`, `facebook_pages` | phone, address, industry tags |
| `social_finder` | LinkedIn and Twitter URLs |
| `crosslinked`, `decision_maker` | decision makers, contact person and title |
| `tech_stack` | technologies (needs `TECH_STACK_WEBSITE_FETCH_ENABLED=1`) |
| `ats_hiring`, `jobspy` | hiring signals, open roles, technologies |
| `wikidata`, `gleif` | firmographics, legal entity and hierarchy (CC0). Use the full legal name for GLEIF. A short name that matches multiple registry entries can return no match instead of a guessed identifier. |
| `sec_edgar` | US filings, funding and executives (set `SEC_EDGAR_USER_AGENT`) |
| `lead_scorer` | score and tier |
| `company_size_heuristic` | company size inference (`COMPANY_SIZE_HEURISTIC_ENABLED=1`) |
| `staffspy` | full LinkedIn roster; opt-in via `STAFFSPY_ENABLED` and a session file |

Every source must respect the target's terms of service; credentialed
providers are inert until their key is set.

## SMTP probe identity

For a self-hosted installation, set `LEADGEN_SMTP_HELO` to your own fully
qualified host name and `LEADGEN_SMTP_MAIL_FROM` to an email address on a
domain you control. Otherwise the bundled verification probe announces
`verify.yupcha.com` and `verify@yupcha.com` by default.

```bash
LEADGEN_SMTP_HELO=verify.example.com
LEADGEN_SMTP_MAIL_FROM=verify@example.com
```

These identify the SMTP verification conversation; the probe does not send
email. Restart the API, worker and MCP processes you run after updating
their environment. This configuration is separate from Reacher's `REACHER_HELLO_NAME` and `REACHER_FROM_EMAIL`.

## Reacher (self-hosted verification)

[Reacher](https://github.com/reacherhq/check-if-email-exists) adds unlimited,
$0 SMTP RCPT probing with catch-all, disposable and role detection. It is
dual-licensed AGPL / commercial and runs as a separate container:

```bash
docker compose --profile reacher up
# then in .env
REACHER_ENABLED=1
REACHER_API_KEY=<the container's header secret>
```

`REACHER_URL` is global and never overridable per workspace (SSRF mitigation).
Most clouds block outbound port 25, so a self-hosted Reacher usually needs a
SOCKS5 proxy (`REACHER_PROXY_*`); otherwise it returns `unknown` and the
cascade falls back to the bundled SMTP probe. A circuit breaker opens after
three consecutive failures for 60 seconds.

## Provenance and licences

With `PROVENANCE_TRACKING_ENABLED=1`, every filled field records its source,
licence (`CC0-1.0`, `CC-BY-4.0`, `public-record`, `scraped`,
`proprietary-api`, `user-provided`, `unknown`), confidence and fetch time,
exposed per cell as `provenance` in the API. Off by default so existing
payloads stay byte-identical.

## Adding a provider with a YAML manifest

A REST provider that needs one synchronous call needs no Go code. Add one YAML
file under `apps/backend-go/internal/manifest/builtin/manifests/<capability>/`.
It is embedded in the binary; there is no list to edit. This is the real
format (the full reference, the testing recipe and the pull request checklist
are in [Provider manifests](/guides/provider-manifests/)):

```yaml
manifest_version: "1"
name: acme_email
display_name: Acme Email Finder
author: your-github-handle
homepage: https://docs.acme.example/api/email-finder   # the vendor's official docs
tags: [email, enrichment, byok]
capability: email
capabilities: [email]
description: Acme /v1/find - full name + company domain -> work email.
default_confidence: 0.8
cost_per_lookup: 0.03          # the published price; 0 means unknown
auth:
  type: header                 # header | bearer | query | none
  param: X-API-Key
  env_var: ACME_API_KEY        # the key is never written in the file
request:
  method: GET
  url: https://api.acme.example/v1/find
  query:
    domain: "{{input.domain}}"
    name: "{{input.full_name}}"
  timeout: 10
response:
  error_path: error            # a truthy value here makes the call fail
  error_message_path: message
  mappings:
    email: "$.data.email"      # every mapping is a $. path
```

Templates are `{{input.field}}` (`company`, `domain`, `website`, `email`,
`linkedin_url`, `full_name`, `first_name`, `last_name`, `phone`, and more).
`request.url` must be `https://`. List a parameter in `request.omit_empty` to
leave it out when the lead has no value, and use `response.value_maps` to
translate a vendor word. The provider stays inert until the key is set.

A manifest also needs entries in the vendor catalog, the workbook provider
registry and the settings registry, plus a fixture copied from the vendor's
docs. Tests tell you which one is missing. The provider manifests page lists
each file.

## CompanyEnrich

CompanyEnrich provides company and people research APIs. Configure `COMPANYENRICH_API_KEY`
in the environment or save it in Settings → Enrichment providers. Six separate, paid,
opt-in workbook providers cover company profiles (`companyenrich_company`), existing-email
person lookup (`companyenrich_person`), workforce (`companyenrich_workforce`), company-domain
people search (`companyenrich_people`), semantic company search (`companyenrich_search`)
and lookalikes (`companyenrich_similar`). Search actions fetch one page of at most ten
results, preserve the full response as JSON text, and do not discover email addresses.
No default waterfall is changed. See the [setup, fields, costs and scope guide](https://github.com/debpalash/OpenGTM/blob/main/docs/providers/companyenrich.md).
