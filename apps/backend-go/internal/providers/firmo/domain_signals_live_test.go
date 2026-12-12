package firmo

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/egress"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/providers"
)

// Small coverage probe, not a representative sample. Only the domain goes in;
// score company names, direct website fingerprints and public job counts. Never
// log third-party strings, headers, response bodies or arbitrary provider errors.
func TestLiveDomainSignals(t *testing.T) {
	if os.Getenv("OPENGTM_LIVE_DOMAIN_SIGNALS") != "1" {
		t.Skip("set OPENGTM_LIVE_DOMAIN_SIGNALS=1 to query public sites and job boards")
	}
	client := egress.NewClientForEnv("production", nil)
	defer client.CloseIdleConnections()
	sites := []string{"stripe.com", "cloudflare.com", "vercel.com"}
	for _, probe := range []struct{ name, field string }{
		{"tech_stack", "technographics"},
		{"jsonld_firmographics", "company"},
		{"ats_hiring", "open_roles"},
	} {
		t.Run(probe.name, func(t *testing.T) {
			p, ok := providers.Get(probe.name)
			if !ok {
				t.Fatal("missing provider")
			}
			hits := 0
			for _, domain := range sites {
				in := providers.Input{Lead: map[string]any{"website": domain}, Field: probe.field}
				if probe.name == "tech_stack" {
					in.Settings = map[string]any{"TECH_STACK_WEBSITE_FETCH_ENABLED": true}
				}
				// Record statuses only; every hop still uses the production transport.
				var statuses []int
				c := *client
				c.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
					resp, err := client.Transport.RoundTrip(req)
					if resp != nil {
						statuses = append(statuses, resp.StatusCode)
					}
					return resp, err
				})
				ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
				out, err := p.Enrich(ctx, &c, nil, in)
				cancel()
				if err != nil || out.CostUSD != 0 {
					t.Errorf("%s http=%v infrastructure_error=%t cost_usd=%g", domain, statuses, err != nil, out.CostUSD)
					continue
				}
				if out.Error != "" {
					reason := out.Error
					switch reason {
					case "robots_disallowed", "No technologies detected", "no_structured_data", "no_board", "response body exceeds 1048576 bytes":
					default:
						reason = "provider_error"
					}
					t.Logf("%s http=%v miss=%s", domain, statuses, reason)
					continue
				}
				if len(statuses) == 0 || statuses[len(statuses)-1] != http.StatusOK {
					t.Errorf("%s http=%v unexpected enrichment from unsuccessful request", domain, statuses)
					continue
				}
				count := validDomainSignals(probe.field, strings.TrimSuffix(domain, ".com"), out)
				t.Logf("%s http=%v validated_%s=%d", domain, statuses, probe.field, count)
				if count > 0 {
					hits++
				} else if out.Value != nil {
					t.Errorf("%s returned an invalid %s", domain, probe.field)
				}
			}
			t.Logf("validated=%d/%d", hits, len(sites))
			if hits == 0 {
				t.Error("no validated results")
			}
		})
	}
}

func validDomainSignals(field, brand string, out providers.Output) int {
	s, _ := out.Value.(string)
	switch field {
	case "company":
		name := strings.ToLower(strings.TrimSpace(s))
		if name == brand || name == brand+", inc." || name == brand+" inc." {
			return 1
		}
	case "technographics":
		var techs []struct {
			Name, Category, Source string
			Confidence             float64
		}
		if json.Unmarshal([]byte(s), &techs) == nil {
			direct := 0
			for _, tech := range techs {
				if tech.Name != "" && tech.Category != "" && tech.Source == "website" && tech.Confidence == confDirect {
					direct++
				}
			}
			return direct
		}
	case "open_roles":
		if out.Extra == nil {
			return 0
		}
		count, _ := out.Value.(int64)
		raw, _ := out.Extra.Get("hiring_signals")
		var board struct {
			ATS, Slug string
			OpenRoles int64 `json:"open_roles"`
			Hiring    bool  `json:"is_hiring"`
		}
		if json.Unmarshal([]byte(providers.Str(raw)), &board) == nil && board.Slug == brand && board.ATS == "greenhouse" && board.Hiring && board.OpenRoles == count {
			return int(count)
		}
	}
	return 0
}
