package collect

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/leadweb"
)

type sourceSettings map[string]string

func (s sourceSettings) Get(_ context.Context, key, def string) (string, error) {
	if v, ok := s[key]; ok {
		return v, nil
	}
	return def, nil
}

// One usable hit per search makes the returned sources the actual dispatch order,
// independent of the completion order within each batch.
func registrySearches(query string, src Sources, capN int) []string {
	web := searchOnlyWeb{hits: []leadweb.Hit{{Title: "Helix Labs", Href: "https://helixlabs.com"}}}
	r := &Runner{Web: web, Sources: src, Sleep: noSleep, Knobs: DefaultKnobs()}
	r.Knobs.RegistrySourceCap = capN
	j := &job{r: r, query: query, healthDisabled: src.HealthDisabled(context.Background())}
	var names []string
	for _, l := range j.searchRegistrySources(context.Background(), false, false) {
		names = append(names, strings.TrimPrefix(l.Source, "registry:"))
	}
	return names
}

func TestRegistryOptIns(t *testing.T) {
	ids := []string{"tripadvisor", "fiverr", "toptal", "freelancer", "devto", "dnb", "companieshouse", "foursquare"}
	settings := sourceSettings{}
	for _, id := range ids {
		settings["SOURCE_"+strings.ToUpper(id)+"_ENABLED"] = "1"
	}
	for _, query := range []string{"software companies", "software companies in London"} {
		t.Run(query, func(t *testing.T) {
			defaults := registrySearches(query, LiveSources{}, len(registry))
			enabled := registrySearches(query, LiveSources{Settings: settings}, len(registry))
			for _, id := range ids {
				if slices.Contains(defaults, id) {
					t.Errorf("%s searched without an opt-in", id)
				}
				want := id != "companieshouse" || strings.Contains(query, "London")
				if slices.Contains(enabled, id) != want {
					t.Errorf("%s: opted-in search wanted %t, got %v", id, want, enabled)
				}
			}
		})
	}
}

func TestRegistryHealthAndRegionBeforeCap(t *testing.T) {
	src := fakeSources{
		enabled: setOf("clutch", "dnb", "foursquare", "companieshouse", "tripadvisor", "fiverr"),
		health:  setOf("dnb"),
	}
	// Foursquare is both US and global; it must not consume both slots. Clutch
	// has its own strategy, Companies House is EU-only and D&B is unhealthy.
	got := registrySearches("hotels in New York", src, 2)
	if !slices.Equal(got, []string{"foursquare", "tripadvisor"}) {
		t.Fatalf("selected %v, want Foursquare then TripAdvisor", got)
	}
}

func TestDisabledJobAndReviewSites(t *testing.T) {
	// An enabled but unhealthy child must be excluded just like a disabled one,
	// including when its listing comes back from a generic query.
	src := fakeSources{enabled: setOf("job_boards", "ambitionbox", "indeed"), health: setOf("indeed")}
	h := newHarness(t, nil, false, src, nil)
	h.web.w = world{Searches: map[string][]map[string]string{
		"software hiring Bangalore company": {
			{"title": "Widgets Jobs", "href": "https://www.naukri.com/widgets-jobs-12"},
			{"title": "More Widgets Careers", "href": "https://www.indeed.com/cmp/More-Widgets/jobs"},
		},
		"site:foundit.in software Bangalore":                 nil,
		"site:ambitionbox.com software Bangalore reviews":    nil,
		"ambitionbox.com software company reviews Bangalore": nil,
		"software company reviews Bangalore": {
			{"title": "Widgets Reviews", "href": "https://www.glassdoor.co.in/Reviews/Widgets-Reviews-E12.htm"},
		},
	}}
	ledger := newFakeLedger(0)
	if err := h.runner.Process(context.Background(), Job{ID: "job1", Query: "software in Bangalore", Ledger: ledger, Store: &fakeStore{}}); err != nil {
		t.Fatal(err)
	}
	h.check(t)
	for _, stage := range ledger.stages {
		if (stage["stage"] == "job_boards" || stage["stage"] == "review_sites") && stage["output_count"] != 0 {
			t.Errorf("disabled site returned results: %v", stage)
		}
	}
}

func TestDiscoveryChildSwitches(t *testing.T) {
	const query = "IT staffing companies in Bangalore"
	h := newHarness(t, nil, false, fakeSources{enabled: setOf("directories", "linkedin")}, nil)
	// Only generic searches should run. Even if they return disabled listings,
	// those listings should not be fetched or turned into directory leads.
	h.web.w = world{Searches: map[string][]map[string]string{
		query + " companies list " + marketDefault(): {
			{"title": "Helix Labs", "href": "https://clutch.co/helix"},
			{"title": "Helix Labs", "href": "https://www.goodfirms.co/helix"},
			{"title": "Helix Labs", "href": "https://justdial.com/helix"},
		},
		query + " top firms Bangalore": nil,
	}}
	ledger := newFakeLedger(0)
	err := h.runner.Process(context.Background(), Job{ID: "job1", Query: query, Ledger: ledger, Store: &fakeStore{}})
	if err != nil {
		t.Fatal(err)
	}
	h.check(t)
	for _, s := range ledger.stages {
		if s["stage"] == "directories" && s["output_count"] != 0 {
			t.Errorf("disabled directory returned leads: %v", s)
		}
	}
}
