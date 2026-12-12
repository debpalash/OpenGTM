package collect

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/browserclient"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/leadweb"
)

// TestLiveRegistrySources is an operator-initiated measurement, not a CI fixture.
// Send fixed company searches only, never workspace queries. Do not load engine
// credentials or proxy settings, follow result links, or print snippets/contacts.
func TestLiveRegistrySources(t *testing.T) {
	selection := strings.TrimSpace(os.Getenv("OPENGTM_LIVE_SOURCES"))
	if selection == "" {
		t.Skip("set OPENGTM_LIVE_SOURCES to a comma-separated list of public source IDs or all")
	}
	bc := browserclient.New(os.Getenv("BROWSER_SERVICE_URL"), os.Getenv("BROWSER_SERVICE_TOKEN"), nil)
	cfg, err := config.LeadwebFrom(func(k string) string {
		switch k {
		case "SEARCH_BACKENDS", "SEARCH_SEARX_ONLY", "SEARXNG_URL", "SEARXNG_DISABLE", "SEARXPOOL_DEFAULT_ENGINES":
			return os.Getenv(k)
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.SearxOnly && !bc.Configured() {
		t.Fatal("set BROWSER_SERVICE_URL and BROWSER_SERVICE_TOKEN for the local browser service")
	}
	cfg.ProxyManagerURL = ""
	web := leadweb.New(cfg, bc, "production", nil)
	ids := strings.Split(selection, ",")
	if selection == "all" {
		ids = ProbeSourceNames()
	}
	var selected []Source
	seen := map[string]bool{}
	for _, id := range ids {
		id = strings.TrimSpace(id)
		s, ok := SourceByName(id)
		if !ok {
			t.Fatal("unknown registry source")
		}
		if id == "linkedin_companies" || id == "generic_companies_list" {
			t.Logf("source=%s status=excluded", id)
			continue
		}
		if !seen[id] {
			selected = append(selected, s)
			seen[id] = true
		}
	}
	var matched, empty, gaps int
	for _, s := range selected {
		var errors, raw int
		p := NativeProber{Search: func(ctx context.Context, q string, n int) ([]leadweb.Hit, error) {
			hits, err := web.Search.ProbeText(ctx, q, n)
			if err != nil {
				errors++
			}
			raw += len(hits)
			return hits, err
		}}
		start := time.Now()
		ctx, cancel := context.WithTimeout(t.Context(), 75*time.Second)
		best, err := p.Probe(ctx, s)
		cancel()
		status := "matched"
		switch {
		case err != nil:
			status = "inconclusive"
			gaps++
		case best == 0:
			status = "empty"
			empty++
		default:
			matched++
		}
		t.Logf("source=%s status=%s raw=%d best=%d unavailable=%d duration_ms=%d", s.Name, status, raw, best, errors, time.Since(start).Milliseconds())
	}
	t.Logf("sources=%d matched=%d empty=%d inconclusive=%d", len(selected), matched, empty, gaps)
	if matched == 0 {
		t.Error("no qualifying search results")
	}
}
