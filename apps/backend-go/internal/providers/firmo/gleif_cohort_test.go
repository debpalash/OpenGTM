package firmo

import (
	"context"
	"encoding/csv"
	"os"
	"regexp"
	"slices"
	"testing"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/egress"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/providers"
)

// Public GLEIF CC0 records. Selection and limits are in docs/benchmarks/gleif-100.md.
func TestGLEIFCohort(t *testing.T) {
	f, err := os.Open("testdata/gleif_companies.csv")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	rows, err := csv.NewReader(f).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 101 || !slices.Equal(rows[0], []string{"company", "lei", "country"}) {
		t.Fatal("expected header plus 100 GLEIF companies")
	}
	rows = rows[1:]
	seen := map[string]bool{}
	counts := map[string]int{}
	valid := regexp.MustCompile(`^[A-Z0-9]{18}[0-9]{2}$`)
	for _, row := range rows {
		if row[0] == "" || !valid.MatchString(row[1]) || seen[row[1]] {
			t.Fatal("invalid or duplicate GLEIF reference")
		}
		seen[row[1]] = true
		counts[row[2]]++
	}
	for _, country := range []string{"US", "GB", "CA", "AU", "IN"} {
		if counts[country] != 20 {
			t.Fatalf("expected 20 records in %s", country)
		}
	}
	mode := os.Getenv("OPENGTM_LIVE_GLEIF_100")
	if mode != "1" && mode != "short" {
		return
	}

	// Keep production egress checks and GLEIF's shared rate limiter. The legal
	// name is the only lookup input. The country and LEI are held out for scoring.
	client := egress.NewClientForEnv("production", nil)
	defer client.CloseIdleConnections()
	p, ok := providers.Get("gleif")
	if !ok {
		t.Fatal("missing GLEIF adapter")
	}
	var returned, correct, errors int
	var cost float64
	var times []time.Duration
	suffix := regexp.MustCompile(`(?i),?\s+((private|pty\.?)\s+)?(llc|inc\.?|ltd\.?|limited|corporation|corp\.?|plc|llp)$`)
	start := time.Now()
	for i, row := range rows {
		company := row[0]
		if mode == "short" {
			company = suffix.ReplaceAllString(company, "")
		}
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
		begin := time.Now()
		out, err := p.Enrich(ctx, client, nil, providers.Input{Lead: map[string]any{"company": company}, Field: "lei"})
		cancel()
		elapsed := time.Since(begin)
		times = append(times, elapsed)
		cost += out.CostUSD
		got, _ := out.Value.(string)
		status := "miss"
		switch {
		case err != nil || (out.Error != "" && out.Error != "no_lei_match"):
			errors++
			status = "error"
		case valid.MatchString(got):
			returned++
			status = "mismatch"
			if got == row[1] {
				correct++
				status = "match"
			}
		}
		t.Logf("row=%d country=%s result=%s duration_ms=%d", i+1, row[2], status, elapsed.Milliseconds())
		if cost != 0 {
			t.Fatal("unexpected charge from a public registry lookup")
		}
	}
	slices.Sort(times)
	t.Logf("returned=%d correct=%d errors=%d p50_ms=%d p95_ms=%d total_ms=%d cost_usd=%.2f",
		returned, correct, errors, times[49].Milliseconds(), times[94].Milliseconds(), time.Since(start).Milliseconds(), cost)
	if returned == 0 {
		t.Fatal("no LEIs returned")
	}
}
