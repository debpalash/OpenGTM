package leadweb

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
)

func TestMonidSearch(t *testing.T) {
	const good = `{"status":"COMPLETED","providerResponse":{"httpStatus":200},"output":{"results":[{"url":"http://127.0.0.1"},{"url":"https://example.org","title":"Example","content":"Snippet"},{"url":"https://example.com"}]}}`
	cfg, err := config.LeadwebFrom(func(k string) string {
		if k == "MONID_API_KEY" {
			return " fixture-key "
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, reply string
		n, want     int
	}{
		{"success", good, 1, 1},
		{"maximum", good, 100, 2},
		{"provider error", strings.Replace(good, "200", "429", 1), 1, 0},
		{"pending", strings.Replace(good, "COMPLETED", "RUNNING", 1), 1, 0},
		{"malformed", good + "{}", 1, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					Provider, Endpoint string
					Input              map[string]any
				}
				if r.Method != "POST" || r.Header.Get("Authorization") != "Bearer fixture-key" || r.URL.RawQuery != "" ||
					json.NewDecoder(r.Body).Decode(&req) != nil || req.Provider != "tavily" || req.Endpoint != "/search" ||
					req.Input["query"] != "company research" || req.Input["max_results"] != float64(min(tc.n, 20)) ||
					req.Input["search_depth"] != "basic" || req.Input["include_raw_content"] != false || req.Input["include_answer"] != false {
					t.Error("unexpected Monid request")
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(tc.reply))
			}))
			defer srv.Close()
			e := NewKeyedEngines(cfg, srv.Client(), nil)
			e.Endpoints = map[string]string{"monid": srv.URL}
			for _, q := range []string{"   ", strings.Repeat("x", 401)} {
				if len(e.Search(context.Background(), q, 1)) != 0 {
					t.Fatal("invalid query")
				}
			}
			hits := e.Search(context.Background(), "company research", tc.n)
			if len(hits) != tc.want || (tc.want > 0 && (hits[0].Title != "Example" || hits[0].Href != "https://example.org" || hits[0].Body != "Snippet")) {
				t.Fatalf("unexpected hits %v", hits)
			}
		})
	}
}
