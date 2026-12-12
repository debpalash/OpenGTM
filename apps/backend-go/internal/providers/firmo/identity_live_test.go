package firmo

import (
	"context"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/egress"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/providers"
)

// Only company names go into resolution. Reference records by identifier:
// https://api.gleif.org/api/v1/lei-records/{lei}, https://www.wikidata.org/wiki/{qid},
// https://data.sec.gov/submissions/CIK{cik}.json. This is a small US public
// company smoke check, not an estimate of general population coverage.
func TestLiveCompanyIdentity(t *testing.T) {
	if os.Getenv("OPENGTM_LIVE_IDENTITY") != "1" {
		t.Skip("set OPENGTM_LIVE_IDENTITY=1 to query public company registries")
	}
	companies := []struct{ name, lei, qid, domain, cik string }{
		{"Microsoft Corporation", "INR2EJN1ERAN0W5ZP974", "Q2283", "microsoft.com", "0000789019"},
		{"Apple Inc.", "HWUPKR0MPOU8FGXBT394", "Q312", "apple.com", "0000320193"},
		{"Amazon.com, Inc.", "ZXTILKJKG63JELOEG630", "Q3884", "amazon.com", "0001018724"},
	}
	for _, source := range []string{"gleif", "wikidata", "sec_edgar"} {
		t.Run(source, func(t *testing.T) {
			var ua string
			if source == "sec_edgar" {
				ua = strings.TrimSpace(os.Getenv("SEC_EDGAR_USER_AGENT"))
				if !strings.Contains(ua, "@") {
					t.Skipf("gap=%d: set SEC_EDGAR_USER_AGENT with an operator contact", len(companies))
				}
			}
			p, ok := providers.Get(source)
			if !ok {
				t.Fatal("provider not registered")
			}
			client := egress.NewClientForEnv("production", nil)
			transport := client.Transport
			defer func() {
				client.Transport = transport
				client.CloseIdleConnections()
			}()
			// Wikidata requests claims by QID but does not expose that ID
			// in the output. Observe it without bypassing production egress.
			var qid string
			var status int
			client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
				if source == "wikidata" {
					q := req.URL.Query()
					if q.Get("action") == "wbgetentities" && q.Get("props") == "claims|descriptions" {
						qid = q.Get("ids")
					}
				}
				resp, err := transport.RoundTrip(req)
				status = 0
				if resp != nil {
					status = resp.StatusCode
				}
				return resp, err
			})
			var correct, wrong, none, gaps int
			for _, company := range companies {
				qid, status = "", 0
				ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
				var got, want string
				var err error
				var out providers.Output
				in := providers.Input{Lead: map[string]any{"company": company.name}}
				switch source {
				case "sec_edgar":
					// Stop before Form D enrichment, which can include people.
					got, err = (secEdgar{}).resolveCIK(ctx, secClient{c: client, ua: ua}, company.name)
					want = company.cik
				case "gleif":
					in.Field = "lei"
					out, err = p.Enrich(ctx, client, nil, in)
					got, _ = out.Value.(string)
					want = company.lei
				case "wikidata":
					in.Field = "website"
					out, err = p.Enrich(ctx, client, nil, in)
					got, want = qid, company.qid
					if err == nil && out.Error == "" && got == want {
						site, _ := out.Value.(string)
						u, parseErr := url.Parse(site)
						if parseErr != nil || strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.") != company.domain {
							t.Errorf("%s: correct QID but unexpected website domain", company.name)
						}
					}
				}
				cancel()
				if out.CostUSD != 0 {
					t.Fatal("unexpected charge for public data")
				}
				result := "correct"
				switch {
				case err != nil || status != http.StatusOK:
					gaps++
					result = "gap"
				case out.Error == "no_lei_match" || out.Error == "not_on_wikidata" || out.Error == "no_fields":
					none++
					result = "none"
				case out.Error != "":
					gaps++
					result = "gap"
				case got == "":
					none++
					result = "none"
				case got != want:
					wrong++
					result = "wrong"
				default:
					correct++
				}
				t.Logf("company=%q result=%s last_http=%d", company.name, result, status)
			}
			t.Logf("correct=%d wrong=%d none=%d gaps=%d", correct, wrong, none, gaps)
			if correct != len(companies) {
				t.Error("not all public company identities resolved correctly")
			}
		})
	}
}
