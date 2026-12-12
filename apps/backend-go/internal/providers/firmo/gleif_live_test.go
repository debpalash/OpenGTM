package firmo

import (
	"context"
	"os"
	"regexp"
	"testing"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/egress"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/providers"
)

// This opt-in smoke test only sends a fixed public company name to GLEIF.
// The transcript suite remains the deterministic check for CI.
func TestLiveGLEIFCompany(t *testing.T) {
	if os.Getenv("OPENGTM_LIVE_GLEIF") != "1" {
		t.Skip("set OPENGTM_LIVE_GLEIF=1 to query the public GLEIF API")
	}
	const company = "Microsoft Corporation"
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	client := egress.NewClientForEnv("production", nil)
	defer client.CloseIdleConnections()
	p, ok := providers.Get("gleif")
	if !ok {
		t.Fatal("GLEIF provider missing")
	}
	out, err := p.Enrich(ctx, client, nil, providers.Input{Lead: map[string]any{"company": company}, Field: "lei"})
	if err != nil {
		t.Fatal(err)
	}
	if out.Error != "" || out.Extra == nil {
		t.Fatalf("no GLEIF record returned (%s)", out.Error)
	}
	lei, _ := out.Value.(string)
	name, _ := out.Extra.Get("legal_name")
	if !regexp.MustCompile(`^[A-Z0-9]{18}[0-9]{2}$`).MatchString(lei) || gleifNorm(providers.Str(name)) != gleifNorm(company) {
		t.Fatal("expected an LEI for the requested company")
	}
	if out.CostUSD != 0 {
		t.Fatal("public registry lookup reported a charge")
	}
}
