package leadweb

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/browserclient"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
)

// Browser is the part of *browserclient.Client leadweb uses (fakes in tests).
type Browser interface {
	Render(ctx context.Context, req browserclient.RenderRequest) (browserclient.RenderResult, error)
	Search(ctx context.Context, req browserclient.SearchRequest) (browserclient.SearchOut, error)
}

// ddgsHost is the backoff key of the keyless (ddgs) search, as legacy.
const ddgsHost = "ddgs"

// Searcher is the legacy resilient search (leadgen/proxy_client.py
// _ResilientDDGS): cached, keyless multi-engine ddgs through the browser
// service over the SEARCH_ATTEMPT_ORDER connections (direct, then a proxy
// from the proxy manager), per-host backoff, then the keyed engines.
type Searcher struct {
	cfg     config.LeadwebSettings
	browser Browser
	cache   *Cache
	backoff *Backoff
	keyed   *KeyedEngines
	proxies *ProxyManager
	searx   *Searx
}

// SearchOptions are per call. Workspace salts the cache key (legacy tenant
// salt: a free-form query never leaks across workspaces). Proxy overrides the
// proxy-manager pick; NoProxy skips the proxy attempt.
type SearchOptions struct {
	MaxResults int // 0 = 10 (ddgs default)
	Workspace  string
	Proxy      browserclient.ProxyURL
	NoProxy    bool
}

// CanSearchWithoutBrowser reports whether a search route exists without DDGS.
func (s *Searcher) CanSearchWithoutBrowser() bool {
	return s != nil && (s.cfg.SearxOnly || s.keyed != nil && len(s.keyed.Configured()) > 0)
}

// SearxOnly also gates discovery adapters that bypass the shared searcher.
func (s *Searcher) SearxOnly() bool { return s.cfg.SearxOnly }

// Text is a web search; news is News. Failures degrade to an empty result.
func (s *Searcher) Text(ctx context.Context, query string, o SearchOptions) []Hit {
	hits, _ := s.run(ctx, "text", query, o, s.cfg.CacheEnabled)
	return hits
}

// ProbeText runs a fresh search with the same engine preferences and backoff
// as collection. A transport failure isn't evidence that a source is empty.
func (s *Searcher) ProbeText(ctx context.Context, query string, n int) ([]Hit, error) {
	return s.run(ctx, "text", query, SearchOptions{MaxResults: n}, false)
}

// News is a news search (no keyed fallback, as legacy).
func (s *Searcher) News(ctx context.Context, query string, o SearchOptions) []Hit {
	hits, _ := s.run(ctx, "news", query, o, s.cfg.CacheEnabled)
	return hits
}

func backendList(b string) []string {
	out := []string{}
	for _, p := range strings.Split(b, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

func (s *Searcher) attempts(proxy browserclient.ProxyURL) []browserclient.ProxyURL {
	var seq []browserclient.ProxyURL
	for _, mode := range s.cfg.SearchAttemptOrder {
		switch mode {
		case "direct":
			seq = append(seq, "")
		case "proxy":
			if proxy != "" {
				seq = append(seq, proxy)
			}
		}
	}
	return seq
}

func (s *Searcher) run(ctx context.Context, method, query string, o SearchOptions, cache bool) ([]Hit, error) {
	n := o.MaxResults
	if n <= 0 {
		n = 10
	}
	var key string
	if cache {
		key = CacheKey(o.Workspace, method, query, n, s.cfg.SearchBackends)
		if hits, ok := s.cache.Get(key); ok {
			return hits, nil
		}
	}
	if s.cfg.SearxOnly {
		hits, err := s.searx.search(ctx, query, method, n)
		if err == nil && cache {
			s.cache.Put(key, hits, len(hits) == 0)
		}
		return hits, err
	}
	var answered bool
	if !s.backoff.Blocked(ddgsHost) {
		proxy := o.Proxy
		if proxy == "" && !o.NoProxy && slices.Contains(s.cfg.SearchAttemptOrder, "proxy") {
			proxy = browserclient.ProxyURL(s.proxies.Get(ctx, ""))
		}
		for _, attempt := range s.attempts(proxy) {
			out, err := s.browser.Search(ctx, browserclient.SearchRequest{
				Query: query, Method: method, MaxResults: n, Backends: backendList(s.cfg.SearchBackends),
				UpstreamProxy: attempt, Timeout: 3 * max(s.cfg.DDGSTimeout, time.Second),
			})
			if err != nil {
				continue // A browser-service outage isn't a proxy or engine failure.
			}
			if out.Error == "" || out.Error == "no_results" {
				answered = true
			}
			if out.Error == "" && len(out.Hits) > 0 {
				hits := toHits(out.Hits)
				if attempt != "" {
					s.proxies.Report(ctx, string(attempt), true)
				}
				s.backoff.RecordSuccess(ddgsHost)
				if cache {
					s.cache.Put(key, hits, false)
				}
				return hits, nil
			}
			if out.Error != "" {
				s.backoff.Record(ddgsHost, out.Error == "rate_limited" || out.Error == "timeout")
				if attempt != "" {
					s.proxies.Report(ctx, string(attempt), false)
				}
			}
		}
	}
	if method == "text" && s.keyed != nil {
		if hits := s.keyed.Search(ctx, query, n); len(hits) > 0 {
			if cache {
				s.cache.Put(key, hits, false)
			}
			return hits, nil
		}
	}
	if !answered {
		return nil, ErrSearchFailed
	}
	if cache {
		s.cache.Put(key, nil, true)
	}
	return nil, nil
}

func toHits(hs []browserclient.SearchHit) []Hit {
	out := make([]Hit, 0, len(hs))
	for _, h := range hs {
		out = append(out, Hit{Title: h.Title, Href: h.URL, Body: h.Body, Date: h.Date, Source: h.Source})
	}
	return out
}

// ErrSearchFailed is returned by WebSearch with raiseErrors when every
// backend failed (legacy raise_errors=True re-raised the ddgs exception).
var ErrSearchFailed = errors.New("leadweb: search failed")

// WebSearch is the legacy enrichment web_search stand-in used by providers:
// SearXNG pool, then direct SearXNG, then ddgs (the configured backends,
// direct, no cache). With raiseErrors a ddgs failure is an error instead of
// an empty result.
func (s *Searcher) WebSearch(ctx context.Context, query string, maxResults int, raiseErrors bool) ([]Hit, error) {
	if maxResults <= 0 {
		maxResults = 10
	}
	hits, err := s.searx.search(ctx, query, "text", maxResults)
	if len(hits) > 0 || s.cfg.SearxOnly {
		if !raiseErrors {
			err = nil
		}
		return hits, err
	}
	// The keyless backends share one backoff with Text/News: while it cools down they are not asked again.
	if s.backoff == nil || !s.backoff.Blocked(ddgsHost) {
		out, err := s.browser.Search(ctx, browserclient.SearchRequest{Query: query, MaxResults: maxResults,
			Backends: backendList(s.cfg.SearchBackends), Timeout: 30 * time.Second})
		if err == nil && out.Error == "" {
			if s.backoff != nil {
				s.backoff.RecordSuccess(ddgsHost)
			}
			return toHits(out.Hits), nil
		}
		if err == nil && s.backoff != nil && (out.Error == "rate_limited" || out.Error == "timeout") {
			s.backoff.Record(ddgsHost, true)
		}
	}
	if raiseErrors {
		return nil, ErrSearchFailed
	}
	return nil, nil
}
