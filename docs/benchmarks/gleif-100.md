# Legal entity lookup with 100 companies

On 13 December 2026 (India time), OpenGTM found a Legal Entity Identifier (LEI) for every name in both runs. **Seven of the shortened names returned the wrong entity.** Keep the full registered name when you have it. Compare the returned name and jurisdiction with your own evidence before relying on a match.

| Input | Valid LEIs returned | Correct LEIs | Errors | Median | 95th percentile | Total | Provider charges reported |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Full legal name | 100/100 | 100/100 | 0 | 2.001 s | 2.062 s | 201.392 s | $0 |
| Legal suffix removed | 100/100 | 93/100 | 0 | 2.001 s | 2.126 s | 203.402 s | $0 |

Each country contributed 20 records. The shorter names matched 20 in the US, 19 in the UK, 18 in Canada, 16 in Australia and 20 in India. See the [per-row measurements](gleif-100-results.csv) and [input names and reference identifiers](../../apps/backend-go/internal/providers/firmo/testdata/gleif_companies.csv). Row numbers start at 1 after the header.

## How to repeat it

The fixture uses public CC0 data from the [GLEIF API](https://www.gleif.org/en/lei-data/gleif-api). For each legal address country (US, GB, CA, AU, IN), we requested the first 200 records with entity status ACTIVE, registration status ISSUED and category GENERAL. We kept the first 20 ending in LLC, Inc, Ltd, Limited, Corporation, Corp, PLC or LLP, allowing common punctuation. The second pass also strips Private or Pty immediately before a suffix.

The [test](../../apps/backend-go/internal/providers/firmo/gleif_cohort_test.go) passes only the company name to the production GLEIF adapter. It counts a valid returned identifier as coverage and compares it to the held-out LEI for correctness. Requests run sequentially with the normal outbound URL checks and rate limiter. Timings include waiting for the limiter. The adapter reports provider charges only. Network and hosting costs are excluded.

Run these from `apps/backend-go` to send the public fixture names to GLEIF. Ordinary unit tests only validate the fixture offline.

```sh
OPENGTM_LIVE_GLEIF_100=1 go test -count=1 -timeout 30m -v -run '^TestGLEIFCohort$' ./internal/providers/firmo
OPENGTM_LIVE_GLEIF_100=short go test -count=1 -timeout 30m -v -run '^TestGLEIFCohort$' ./internal/providers/firmo
```

**Limits.** The same registry supplied the reference data and served the lookups. Every company was known to be present. This small convenience sample measures name resolution within one registry. It cannot estimate coverage for an arbitrary prospect list, email accuracy, hiring data quality, or the cost of other providers. Registry data and ranking can change between runs.
