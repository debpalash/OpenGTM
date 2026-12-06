# B2B SaaS outbound list from an ICP

**For:** a founder or SDR who can describe their ideal customer in a sentence and
wants a reviewed, verified list and a draft sequence.
**Outcome:** a workbook of target companies with decision makers, verified emails
and a one-line reason each fits, ready to review before anything is sent.
Read the [shared setup and compliance notes](README.md) first.

## Steps

1. **Start from a recipe or a blank workbook.** Open **Enrich, Templates** and
   choose **Use template** on `saas-buyers-review-sites` or `founder-outreach`,
   or **Enrich, Workbooks, New workbook** for a blank one.
2. **Describe the ICP.** In the workbook, open **Source Engine** and write the ICP
   in the description box, for example "B2B payroll software companies in the UK,
   20-200 employees". Set a target row count (start with 50). Preview before you
   write rows.
3. **Pick public sources.** Prefer directory, review-site and startup sources in
   the **Find, Data sources** page. Leave off anything that needs a login.
4. **Add enrichment columns** with **Add column**: **Find Email** (waterfall),
   **Decision Makers**, **Verify Email** (`mailscout`), **Company Info**.
5. **Add an AI column.** **ICP Match** (High/Medium/Low with one reason) and
   **Personalized Intro** are in the AI Formula presets. Requires an LLM key.
6. **Check the cost, then set the ceiling.** Read `Next run est` in the cost pill.
   In **Source Engine, Budget** set a **Spend ceiling** (for example $5) and run.
7. **Review in the grid.** Click a filled cell to see which provider produced it
   and at what confidence. Delete weak rows; sort by the ICP Match column.
8. **Draft, do not blast.** On a company, **Draft outreach** prepares a sequence
   from the saved research; the new sequence starts with zero recipients.
   **Outreach** is where you configure SMTP (**Settings, Email**), set the send
   window and daily limit, and enroll people deliberately.

## Providers

| Step | Zero-key | BYOK (optional) |
| --- | --- | --- |
| Email lookup | `ddg_email`, `email_harvester`, `website_scraper` | `hunter_io` (free tier 25/month), `apollo_io`, `prospeo`, `snovio` |
| Decision makers | `crosslinked`, `decision_maker` | `apollo_io`, `people_data_labs` |
| Verify | `mailscout` | `neverbounce_verify`, `kickbox_verify`, `bouncer_verify`, Reacher (self-hosted) |
| AI columns | none | an LLM key in **Settings, AI Providers** |

## Expected cost behavior

- A free-only waterfall reads `$0.000`; `best` and `worst` differ only when paid
  providers are in the chain.
- Worst case assumes every paid provider is tried for every row; best case, the
  cheapest paid hit. The ordered waterfall stops at the first confident hit.
- With a ceiling set, once the remainder is smaller than a provider's price that
  provider is dropped from the chain rather than overspending. AI columns reserve
  before each call and are refused at the ceiling.
- Example from the spend docs: 50 rows with four paid email providers is up to
  $6.00 worst case versus $1.00 best case. Your numbers will differ.

## Compliance notes

- Cold email to US recipients and UK **corporate** subscribers is the only motion
  these notes assume. Remove German and Austrian domains from the list.
- Confirm the entity type for UK recipients; a sole trader's address is not a
  corporate address.
- Set `OUTREACH_FOOTER` (your physical postal address), keep the unsubscribe link,
  and send from a dedicated domain, not Google Workspace.
- Record your lawful basis in the sequence's `consent_basis` and tell recipients
  where their data came from.
