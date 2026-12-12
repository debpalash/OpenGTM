package firmo

import (
	"context"
	"encoding/csv"
	"os"
	"regexp"
	"testing"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/egress"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/providers"
)

func TestLegalNameResolution(t *testing.T) {
	for _, tc := range []struct {
		company string
		names   []string
		next    bool
		want    string
	}{
		{"Acme", []string{"Acme Industries", "ACME Pty. Limited"}, false, "ACME Pty. Limited"},
		{"Acme", []string{"Acme Inc.", "Acme Ltd."}, false, ""},
		{"Acme Corp", []string{"Acme Incorporated"}, false, ""},
		{"Acme Group Holdings", []string{"Acme Ltd", "Acme Group Holdings Private Limited"}, false, "Acme Group Holdings Private Limited"},
		{"Mécanicad", []string{"Mecanicad Inc.", "MÉCANICAD INC."}, false, "MÉCANICAD INC."},
		{"新星", []string{"恒星"}, false, ""},
		{"Acme", []string{"Acme Inc."}, true, ""},
		{"Acme Inc.", []string{"Acme Inc.", "Acme Industries Inc."}, true, "Acme Inc."},
		{"Acme Inc.", []string{"Acme Inc.", "ACME INC"}, true, ""},
	} {
		t.Run(tc.company, func(t *testing.T) {
			var rows []any
			for _, name := range tc.names {
				rows = append(rows, map[string]any{"attributes": map[string]any{"entity": map[string]any{"legalName": map[string]any{"name": name}}}})
			}
			data := map[string]any{"data": rows}
			if tc.next {
				data["links"] = map[string]any{"next": "https://api.gleif.org/next"}
			}
			got, err := uniqueLegalRecord(data, tc.company)
			if err != nil {
				t.Fatal(err)
			}
			if got == nil && tc.want == "" {
				return
			}
			name, err := gleifLegalName(got)
			if err != nil || name != tc.want {
				t.Fatalf("name=%q err=%v want %q", name, err, tc.want)
			}
		})
	}
}

func TestShortNameExcludesObsoleteIdentifiers(t *testing.T) {
	record := func(id, entity, registration string) any {
		return map[string]any{"id": id, "attributes": map[string]any{
			"entity":       map[string]any{"legalName": map[string]any{"name": "Northwind Ltd."}, "status": entity},
			"registration": map[string]any{"status": registration},
		}}
	}
	for _, stale := range []any{record("old", "INACTIVE", "LAPSED"), record("old", "ACTIVE", "RETIRED"), record("old", "ACTIVE", "DUPLICATE")} {
		got, err := uniqueLegalRecord(map[string]any{"data": []any{stale, record("current", "ACTIVE", "ISSUED")}}, "Northwind")
		id, _ := get(got, "id")
		if err != nil || id != "current" {
			t.Fatalf("id=%v error=%v", id, err)
		}
	}
}

// Recheck the seven incorrect short-name matches from docs/benchmarks/gleif-100-results.csv.
// This deliberately hard sample measures recovery, not overall accuracy.
func TestLiveGLEIFShortNames(t *testing.T) {
	if os.Getenv("OPENGTM_LIVE_GLEIF_SHORT_NAMES") != "1" {
		t.Skip("opt in to seven public registry lookups")
	}
	f, err := os.Open("testdata/gleif_companies.csv")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	rows, err := csv.NewReader(f).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	client := egress.NewClientForEnv("production", nil)
	defer client.CloseIdleConnections()
	suffix := regexp.MustCompile(`(?i),?\s+((private|pty\.?)\s+)?(llc|inc\.?|ltd\.?|limited|corporation|corp\.?|plc|llp)$`)
	var correct, missing, wrong, gaps int
	for _, row := range []int{22, 48, 49, 61, 62, 69, 76} {
		short := suffix.ReplaceAllString(rows[row][0], "")
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
		out, err := (gleif{}).Enrich(ctx, client, nil, providers.Input{Field: "lei", Lead: map[string]any{"company": short}})
		cancel()
		switch {
		case err != nil || out.CostUSD != 0 || (out.Error != "" && out.Error != "no_lei_match"):
			gaps++
			t.Errorf("row=%d lookup unavailable or not free", row)
		case out.Error == "no_lei_match":
			missing++
			t.Logf("row=%d no match", row)
		case out.Value == rows[row][1]:
			correct++
			t.Logf("row=%d correct", row)
		default:
			wrong++
			t.Errorf("row=%d wrong identifier", row)
		}
	}
	t.Logf("correct=%d missing=%d wrong=%d gaps=%d", correct, missing, wrong, gaps)
	if correct == 0 {
		t.Fatal("no previous mismatch resolved")
	}
}
