# Buying-signal watchlist routed to your CRM

**For:** a sales team with a target-account list that wants to hear when something
changes (funding, hiring, news, leadership) and have it land in a CRM or Slack.
**Outcome:** scheduled watches on named accounts, a signal feed, and an automation
or audience that sends new signals to a webhook or CRM. Read the
[shared setup and compliance notes](README.md) first.

## Prerequisite

Watches are off by default. Set `INTENT_POLLER_ENABLED=1` in `.env` (and use the
default PostgreSQL lead store), then restart the stack: `docker compose up -d`.
Without it the **Watches** page cannot poll.

## Steps

1. **Load the accounts.** **Records, Companies**: import a CSV of your target
   accounts (a Clay export maps automatically).
2. **Create watches.** Open **Find, Watches** and choose **New Watch**. Pick the
   **Kind**, set the **Interval** (hourly, daily or weekly) and the **Target**
   (a company domain, an RSS URL or an account group).
   - `funding`: SEC Form D filings and appointments (US filings only).
   - `hiring`: job postings, emits `hiring_surge` and `new_tech_adopted`.
   - `feed`: any RSS or Atom URL, such as a company newsroom.
   - `company`: all of the above for one domain.
   - `job_change`: a list of up to 500 contacts, polled weekly.
   - `account_group`: a saved group of accounts.
3. **Route signals out.** In the same dialog enter a **Webhook URL** to create an
   automation that posts each new signal there; or build an **Engage, Automations**
   rule. Under **Settings, Integrations** add your CRM token (`HUBSPOT_TOKEN`, or
   `SALESFORCE_INSTANCE_URL` plus `SALESFORCE_ACCESS_TOKEN`, or Attio).
4. **Triage.** **Find, Signals** shows the feed by type and weight (funding 10,
   job change 9, hiring 8, growth 7, tech change 6, news 5, website change 4,
   social activity 3).
5. **Push to CRM.** Save an **Audience** from the matching companies
   (**Records, Audiences, New audience**) and attach a HubSpot, Salesforce, Attio,
   Slack, Sheets or webhook destination. Review the audience before activating.
6. **Poll once manually** with poll-now to confirm it works. The first poll records
   a baseline and does not emit signals unless `INTENT_POLLER_BACKFILL=1`.

## Providers and credentials

All watches use free public data (SEC EDGAR needs `SEC_EDGAR_USER_AGENT`), so no
data-vendor key is needed. Destinations use your own tokens. Activation
integrations are `beta` in 4.0.0: test with a sandbox CRM account first, because
nothing has been validated against live CRM traffic yet.

## Expected cost behavior

Watches cost $0 in provider fees and are bounded by `INTENT_POLLER_MAX_WATCHES_PER_WS`
(200 per workspace) and an optional daily poll budget. AI summaries of a signal, if
you add them, count against the workbook ceiling.

## Compliance notes

- Signals are about companies; personal-data signals such as `job_change` on named
  individuals need a lawful basis and a way to opt out. Keep that list small and
  documented.
- Signal-triggered outreach is still cold outreach under the
  [shared rules](README.md#compliance-for-every-playbook): do not auto-send. Route
  signals to a person.
- Consent-gated ad audiences are available only with the required consent flags;
  do not upload lists of people who have not consented.
- Do not poll sources faster than they allow or around their terms.
