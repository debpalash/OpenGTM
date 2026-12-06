# Partnership and recruiting-agency sourcing

**For:** a partnerships or channel lead who needs agencies, resellers, integrators
or recruiting firms to work with, and a recruiter who wants a map of employers
that are hiring. Read the [shared setup and compliance notes](README.md) first.
**Outcome:** a ranked list of organizations (not individuals) with a reason each
is a fit and a named contact route, reviewed by a human before any outreach.

This playbook is about **organizations**. Building lists of individual candidates
means processing personal data about people who have not dealt with you; if you do
that, you need your own lawful basis and notices, and you must not scrape logged-in
profiles. OpenGTM is not designed or documented for candidate sourcing.

## Steps: partnership sourcing

1. **Source from directories.** In **Enrich, Workbooks, New workbook, Source
   Engine**, describe the partner, for example "Salesforce implementation partners
   in the UK", and prefer directory, review and
   freelance-marketplace categories in **Find, Data sources**
   (for example `clutch`, `g2`, `capterra`).
2. **Add research.** Add an **AI Research** column (needs an LLM key) with a
   prompt such as "Which products do they implement, which clients do they cite,
   how big is the team?". Research columns cite the pages they fetched; check them.
3. **Score.** Add an **ICP Match**-style AI column ("High/Medium/Low for a partner
   of our product, with one reason") and sort.
4. **Find the right contact route.** **Decision Makers** and `website_scraper` for
   a partnerships page or generic address.
5. **Review, then draft.** **Draft outreach** on a company prepares an editable
   draft from the saved research. Enroll only people you have reviewed.

## Steps: hiring map for recruiters

1. Source target employers as above.
2. Add a **Hiring Signals** column (`jobspy_signals`, job postings) or a watch on
   the account (see the [signal playbook](signal-watchlist-to-crm.md)): `hiring`
   watches emit `hiring_surge`.
3. Sort by hiring signals and review manually.

## Providers

| Step | Zero-key | BYOK |
| --- | --- | --- |
| Discover | directory/registry sources | n/a |
| Research | none | LLM key in **Settings, AI Providers** |
| Contact route | `website_scraper`, `decision_maker`, `crosslinked` | `apollo_io`, `hunter_io` |
| Hiring | `ats_hiring`, `jobspy` | n/a |

## Expected cost behavior

Free until you add paid providers or AI columns. AI research is the usual cost:
it is reserved per call and refused at the workbook ceiling. Set the ceiling
before the first research run.

## Compliance notes

- Partnership emails are still **commercial email**: US CAN-SPAM elements apply
  (postal address, opt-out), UK corporate subscribers only, no cold email into
  Germany or Austria, CASL consent in Canada. A personal-sounding "partnership"
  framing does not change this.
- Do not scrape LinkedIn or any logged-in source. Do not automate LinkedIn
  connection requests or messages.
- Do not email GitHub issue authors or stargazers of other projects you found
  while researching them.
- Research notes about a company are fine; keep notes about individuals factual and
  limited to what you need, and expect to show them on request.
