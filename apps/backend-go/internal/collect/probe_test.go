package collect

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/leadweb"
)

func recordedProber(w Web) NativeProber {
	return NativeProber{Search: func(ctx context.Context, q string, n int) ([]leadweb.Hit, error) {
		return w.Search(ctx, q, n), nil
	}}
}

func TestProbeDoesNotPenalizeMissingEvidence(t *testing.T) {
	for _, tc := range []struct {
		name string
		hits []leadweb.Hit
		want int
	}{
		{"empty", nil, -1},
		{"unrelated", []leadweb.Hit{{Title: "Offsite", Href: "https://unrelated.test"}}, -1},
		{"on site", []leadweb.Hit{{Title: "Directory", Href: "https://www.indiamart.com/company"}}, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			p := NativeProber{Search: func(context.Context, string, int) ([]leadweb.Hit, error) {
				calls++
				if calls == 1 {
					return nil, leadweb.ErrSearchFailed
				}
				return tc.hits, nil
			}}
			got, err := p.SourceProbe(t.Context(), []string{"indiamart"}, time.Second)
			y := got["indiamart"]
			if err != nil || (tc.want < 0 && y != nil) || (tc.want >= 0 && (y == nil || *y != tc.want)) {
				t.Fatalf("unexpected probe: %v %v", got, err)
			}
		})
	}
}

type slowWeb struct{ fakeWeb }

func (s *slowWeb) Search(ctx context.Context, q string, n int) []leadweb.Hit {
	<-ctx.Done()
	return nil
}

func TestProbeCountsOnlyDistinctScopedHits(t *testing.T) {
	s := Source{QueryTemplates: []string{"{q} site:directory.example/companies"}}
	w := &fakeWeb{w: world{Searches: map[string][]map[string]string{
		"software companies site:directory.example/companies": {
			{"title": "Outside", "href": "https://notdirectory.example/companies/a"},
			{"title": "Unrelated", "href": "https://directory.example.org/companies/b"},
			{"title": "Wrong section", "href": "https://directory.example/companies-other/c"},
			{"title": "Attachment", "href": "https://directory.example/companies/list.pdf"},
			{"title": "A", "href": "https://directory.example/companies/a"},
			{"title": "A again", "href": "https://directory.example/companies/a#about"},
			{"href": "https://directory.example/companies/no-title"},
			{"title": "B", "href": "https://uk.directory.example/companies/b"},
		},
		"marketing agency site:directory.example/companies": {
			{"title": "C", "href": "https://directory.example/companies/c"},
			{"title": "Traversal", "href": "https://directory.example/companies/%2e%2e/advertising"},
			{"title": "Userinfo", "href": "https://user@directory.example/companies/account"},
		},
	}}}
	const second = "marketing agency site:directory.example/companies"
	if got := qualifyingHits(second, w.Search(t.Context(), second, ProbeMaxResults)); len(got) != 1 || got[0].Title != "C" {
		t.Fatalf("unexpected out-of-scope results: %+v", got)
	}
	if got, err := recordedProber(w).Probe(t.Context(), s); err != nil || got != 2 {
		t.Fatalf("best search should contain A and B only, got %d results", got)
	}
}

func TestLiveDirectoryAttribution(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"results":[
			{"title":"Other Business","url":"https://unrelated.test/firm"},
			{"title":"Lookalike","url":"https://indiamart.com.example/firm"},
			{"title":"Helix Labs","url":"https://www.indiamart.com/helixlabs/"},
			{"title":"Duplicate","url":"https://www.indiamart.com/helixlabs/#contact"}]}`)
	}))
	defer srv.Close()
	cfg, err := config.LeadwebFrom(func(k string) string {
		return map[string]string{"SEARCH_SEARX_ONLY": "1", "SEARXNG_URL": srv.URL}[k]
	})
	if err != nil {
		t.Fatal(err)
	}
	web := leadweb.New(cfg, nil, "production", nil)
	src, _ := SourceByName("indiamart")
	j := job{query: "software companies", r: &Runner{Web: LiveWeb{W: web, WS: "one"}, Sleep: noSleep, Knobs: DefaultKnobs()}}
	got := j.searchSource(t.Context(), src, "Bangalore")
	if len(got) != 1 || got[0].Company != "Helix Labs" || got[0].Source != "registry:indiamart" || got[0].Website != "" {
		t.Fatalf("directory credited for unrelated leads or used as a company website: %+v", got)
	}
	n, err := (NativeProber{Search: web.Search.ProbeText}).Probe(t.Context(), src)
	if err != nil || n != 1 {
		t.Fatalf("source health disagrees with live search: %d %v", n, err)
	}
}

func TestNativeProber(t *testing.T) {
	names, _ := NativeProber{}.SourceList(context.Background(), time.Second)
	if len(names) != len(registry) {
		t.Fatalf("source list %d want %d (disabled sources included)", len(names), len(registry))
	}
	p := recordedProber(&fakeWeb{w: loadWorld(t)})
	got, err := p.SourceProbe(context.Background(), []string{"indiamart", "nope"}, 5*time.Second)
	// Both recorded IndiaMart queries returned unrelated sites.
	if err != nil || got["indiamart"] == nil || *got["indiamart"] != 0 || got["nope"] != nil {
		t.Fatalf("probe = %v %v", got, err)
	}
	got, _ = recordedProber(&slowWeb{}).SourceProbe(context.Background(), []string{"indiamart"}, 50*time.Millisecond)
	if got["indiamart"] != nil {
		t.Fatalf("an unfinished probe must be nil, got %v", *got["indiamart"])
	}
}
