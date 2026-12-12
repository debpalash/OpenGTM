package collect

import (
	"context"
	"net/url"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/leadweb"
)

// The native source-health probe (source_health._run_probe): replaces the Python worker's
// /internal/leadgen/source-list and /internal/leadgen/source-probe RPCs.

// CanaryQueries are CANARY_QUERIES: (query, city) pairs run through the live path per source.
var CanaryQueries = [][2]string{{"software companies", "Bangalore"}, {"marketing agency", "New York"}}

// ProbeMaxResults is PROBE_MAX_RESULTS (the live registry path's max_results).
const ProbeMaxResults = 8

// qualifyingHits applies the same scope to live collection and source health.
// Search returns a caller-owned slice. Compact it without retaining duplicates.
func qualifyingHits(query string, hits []leadweb.Hit) []leadweb.Hit {
	var site, prefix string
	for token := range strings.FieldsSeq(query) {
		if scope, ok := strings.CutPrefix(token, "site:"); ok {
			site, prefix, _ = strings.Cut(scope, "/")
			site = strings.ToLower(strings.TrimSuffix(site, "."))
			prefix = strings.TrimSuffix(prefix, "/")
			break
		}
	}
	out := hits[:0]
	seen := make(map[string]struct{}, len(hits))
	for _, h := range hits {
		if strings.TrimSpace(h.Title) == "" || leadweb.IsJunkURL(h.Href) {
			continue
		}
		u, err := url.Parse(h.Href)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil {
			continue
		}
		host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
		if site != "" && host != site && !strings.HasSuffix(host, "."+site) {
			continue
		}
		if prefix != "" {
			p := path.Clean(u.Path)
			if p != "/"+prefix && !strings.HasPrefix(p, "/"+prefix+"/") {
				continue
			}
		}
		link, _, _ := strings.Cut(h.Href, "#")
		if _, ok := seen[link]; ok {
			continue
		}
		seen[link] = struct{}{}
		out = append(out, h)
	}
	return out
}

// Probe counts distinct search results, not verified companies. Engines sometimes
// ignore site: entirely. An unrelated result must not keep a failing source healthy.
// A positive sample is evidence even when another search fails. Reporting zero
// requires all searches to have completed.
func (p NativeProber) Probe(ctx context.Context, s Source) (int, error) {
	best := 0
	var failure error
	for _, c := range CanaryQueries {
		qs := BuildQueries(s, c[0], c[1])
		if len(qs) == 0 {
			continue
		}
		hits, err := p.Search(ctx, qs[0], ProbeMaxResults)
		if err != nil {
			failure = err
			continue
		}
		best = max(best, len(qualifyingHits(qs[0], hits)))
	}
	if best == 0 {
		return 0, failure
	}
	return best, nil
}

// ProbeSourceNames is get_all_sources(enabled_only=False): every registry source, disabled ones
// included so they can recover.
func ProbeSourceNames() []string {
	var out []string
	for _, s := range AllSources("", false) {
		out = append(out, s.Name)
	}
	return out
}

// SourceByName is source_registry.get_source.
func SourceByName(name string) (Source, bool) {
	for _, s := range registry {
		if s.Name == name {
			return s, true
		}
	}
	return Source{}, false
}

// NativeProber is the leadjobs.Prober of GO_NATIVE_SOURCE_PROBE: the registry source list and
// the canary probes in process (no Python worker).
type NativeProber struct {
	Search func(context.Context, string, int) ([]leadweb.Hit, error)
}

// SourceList is get_all_sources(enabled_only=False) names.
func (p NativeProber) SourceList(context.Context, time.Duration) ([]string, error) {
	return ProbeSourceNames(), nil
}

// SourceProbe probes one batch concurrently; a source whose probe did not finish within timeout
// answers nil (the health job then treats the run as an outage), as the RPC did.
func (p NativeProber) SourceProbe(ctx context.Context, names []string, timeout time.Duration) (map[string]*int, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	out := make(map[string]*int, len(names))
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, n := range names {
		s, ok := SourceByName(n)
		if !ok {
			continue
		}
		goSafe(&wg, "probe "+n, func() {
			y, err := p.Probe(ctx, s)
			if err != nil || ctx.Err() != nil {
				return
			}
			mu.Lock()
			out[n] = &y
			mu.Unlock()
		}, nil) // a crashed probe answers nil, as an unfinished one
	}
	wg.Wait()
	return out, nil
}
