# Web search backends

- Collection and source health use keyless search through the browser service, then the configured
  `SEARCH_FALLBACK_ORDER` engines. Most fallbacks require a key; Keenable also offers an opt-in public endpoint.
- Provider `WebSearch` tries a SearXNG pool (`SEARXPOOL_URL`), then direct SearXNG (`SEARXNG_URL`),
  then DDGS with the same `SEARCH_BACKENDS` selection. It does not use the collection API fallback chain.

`SEARCH_BACKENDS` selects collection's keyless engines. `BROWSER_SEARCH_BACKENDS` is the service default
for requests that omit their engine list. Both default to `duckduckgo, brave, mojeek, yahoo`.
The installed DDGS version disables the Google and Bing text adapters. An unsupported selection does
not authorize trying other engines. Use `auto` only if every available adapter is acceptable.

## Restrict web discovery to one SearXNG instance

Set `SEARCH_SEARX_ONLY=true` and an explicit `SEARXNG_URL` on the API and workers, then restart them.
Use an operator-controlled HTTPS endpoint with JSON search enabled. Credentials, query strings and
fragments are not accepted in the URL. No pool, DDGS, proxy manager or search API fallback is tried,
even if the server is down or returns no matches. Collection skips the direct Maps and decision-maker
browser adapters. External document catalog search is unavailable. The browser is optional for search;
it is still needed for browser-based page extraction.

By default the instance selects its own upstream engines. Set `SEARXPOOL_DEFAULT_ENGINES` explicitly
to narrow them. **SearXNG can forward queries and log them.** Review its configuration. This is not
offline mode: website visits, DNS, AI, other enrichment providers and destinations have separate
egress paths. Restrict outbound network access independently for sensitive deployments.

## Check live results without paying for a fallback

Use the restricted settings above, or run your browser service with `BROWSER_SERVICE_URL` and
`BROWSER_SERVICE_TOKEN` set. From `apps/backend-go`:

```sh
OPENGTM_LIVE_SOURCES=clutch,g2,indiamart go test -count=1 -v ./internal/collect -run '^TestLiveRegistrySources$'
```

This sends two fixed public company searches per source, not your records. It uses the restricted
SearXNG route when selected, otherwise `SEARCH_BACKENDS`,
but no search API keys, customer data, saved results, or upstream proxy settings. `all` includes
opt-in directories and excludes LinkedIn and the generic contact-list query. A match means at least
one qualifying link, not a verified company or contact. `best` is the larger of the two distinct
link counts. An unavailable search with no positive evidence is **inconclusive**, not a zero.
The test fails if nothing matches; inspect the individual rows for partial coverage.

## What to expect from keyless search

The keyless backends are public search pages. From a server or datacentre address they are routinely blocked: Brave
answers 429, Mojeek 403, DuckDuckGo 202 or a timeout. That is the engines' policy, not a bug here, and the product does
not try to get around it (no fingerprint spoofing, no proxy rotation to defeat a block).

If keyless search is blocked, configure a fallback for the affected workflow:

- Set one of the keys in `.env` (`SERPAPI_KEY`, `BRAVE_SEARCH_KEY`, `BING_SEARCH_KEY`, `GOOGLE_CSE_KEY` with `GOOGLE_CSE_ID`,
  `SERPINGAPI_API_KEY`, `SERPLY_API_KEY`, ...).
- For provider `WebSearch`, run SearXNG and set `SEARXNG_URL` (or `SEARXPOOL_URL` for a pool).

## How the keyless path behaves when a backend says no

- The browser service remembers what each backend last answered (`scrapers/backend_health.py`). A backend that
  answered 429, 403, 202 or 503 is not asked again for 5 minutes (doubling up to 1 hour while it keeps refusing);
  one that timed out or failed is left alone for 1 minute (doubling up to 10 minutes). A 200 clears it. Before this, a
  fresh engine set asked every backend on every query, so a backend that had just said 429 was asked again at once and
  a dead backend cost a full search timeout (10 s) per query.
- When every configured backend is cooling down, the query fails at once as `rate_limited` without a single request,
  and the Go side grows its own keyless backoff (`ddgs` key) so keyed fallbacks run next.
- `WebSearch` (used by providers) shares that Go backoff with the sourcing search: a blocked answer grows it, a
  cooling backoff skips the keyless call, and an answer clears it.
