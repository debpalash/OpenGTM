# Local services: find local businesses with Google Maps data

**For:** a business that sells to other local businesses (web design, bookkeeping,
cleaning, equipment, insurance) or a local-services operator researching partners
and competitors in one city.
**Outcome:** a list of businesses in a city with phone, address and website, with
numbers verified before you call or email. Read the
[shared setup and compliance notes](README.md) first.

## Steps

1. **Search.** Open **Find, Search** and enter a query with a city, for example
   "dental clinics in Leeds". Collection runs a Maps lookup only when the query
   names a recognized city; vague queries skip it.
2. **Source into a workbook.** In **Enrich, Workbooks, New workbook**, open
   **Source Engine** and describe the businesses and the city (keywords and
   exclusions help, for example exclude "franchise").
3. **Fill gaps with the Maps providers.** Add a column with **Find Phone** and
   **Company Info**, then add `google_maps` or `scavio_maps` to the chain if you
   have a key (they fill phone, address, and for Scavio category and rating).
   `local_business` and `facebook_pages` are free and fill phone, address and
   industry tags from public pages.
4. **Find a contact.** **Decision Makers** and `website_scraper` pull a name or a
   generic address from the business's own site.
5. **Verify.** **Verify Email** (`mailscout`) for addresses; `numverify` (BYOK)
   for phone line type.
6. **Check cost, set a ceiling, run.** See the cost pill and **Source Engine,
   Budget**.
7. **Export.** Add a **Sheets** or **Webhook** output column, or an **Audience**
   saved for your sales tool.

## Providers

| Need | Zero-key | BYOK |
| --- | --- | --- |
| Discover businesses | Maps and directory collection via the internal browser service (public pages, logged out) | n/a |
| Phone and address | `local_business`, `facebook_pages`, `website_scraper` | `google_maps` ($200/month Google credit, about $0.005 per lookup list price), `scavio_maps` (50 free credits on signup) |
| Verify | `mailscout` | `numverify` |

The browser service must be running (it is in the default Compose stack, not in
**lite mode**, where collection and scraping fail by design).

## Expected cost behavior

Discovery and the free providers cost $0. Google Maps and Scavio lookups are
priced per lookup; the estimate multiplies rows by the list price, and your
ceiling stops further paid lookups. Check the vendor's current pricing and quota.

## Compliance notes

- Use only public, logged-out pages. Do not log in to any platform to collect.
- Check Google Maps and each directory's terms of use for your jurisdiction and
  use case before bulk collection; the Maps API providers (BYOK) are the cleaner
  route for volume.
- **Phone outreach is the highest-risk channel here.** No cold SMS. No AI voice
  calls to mobiles without prior express written consent. Check do-not-call
  registers for the country (TCPA and state rules in the US, TPS in the UK, and
  similar). Sole traders and one-person businesses are often treated as
  individuals: do not assume a business line is exempt.
- Email: corporate role addresses only if you are in the UK; do not email Germany
  or Austria; US needs the CAN-SPAM elements.
- Many local businesses are sole traders; their details are personal data.
