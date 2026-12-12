package leadweb

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/egress"
)

// Searx is the self-hosted SearXNG path of the legacy enrichment web_search
// stand-in: the pool gateway (SEARXPOOL_URL), then a direct SearXNG
// (SEARXNG_URL). Both are operator-configured internal hosts, allow-listed
// explicitly on the egress client.
type Searx struct {
	pool, direct string
	engines      string
	disabled     bool
	timeout      time.Duration
	hc           *http.Client
}

// NewSearx builds the client; hc nil builds the allow-listed egress client.
func NewSearx(cfg config.LeadwebSettings, hc *http.Client) *Searx {
	if hc == nil {
		hc = egress.NewOperatorClient(append(allowHostsFor(cfg.SearxPoolURL), allowHostsFor(cfg.SearxngURL)...))
	}
	return &Searx{pool: cfg.SearxPoolURL, direct: cfg.SearxngURL, engines: cfg.SearxEngines, disabled: cfg.SearxDisabled,
		timeout: cfg.SearxTimeout, hc: hc}
}

// Only an explicit results array is evidence of a completed search. A failed
// engine set must not make source health record a zero or poison the empty cache.
func (s *Searx) search(ctx context.Context, query, method string, n int) ([]Hit, error) {
	if s == nil || s.disabled {
		return nil, ErrSearchFailed
	}
	if s.pool != "" && method == "text" {
		u := s.pool + "/search?" + encodeParams([]param{{"q", query}, {"n", "4"}})
		if hits, err := s.get(ctx, u, n); len(hits) > 0 || s.direct == "" {
			return hits, err
		}
	}
	if s.direct == "" {
		return nil, ErrSearchFailed
	}
	ps := []param{{"q", query}, {"format", "json"}}
	if s.engines != "" {
		ps = append(ps, param{"engines", s.engines})
	}
	if method == "news" {
		ps = append(ps, param{"categories", "news"})
	}
	return s.get(ctx, s.direct+"/search?"+encodeParams(ps), n)
}

func (s *Searx) get(ctx context.Context, u string, n int) ([]Hit, error) {
	timeout := s.timeout
	if timeout <= 0 {
		timeout = 12 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, ErrSearchFailed
	}
	resp, err := s.hc.Do(req)
	if err != nil {
		return nil, ErrSearchFailed
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, ErrSearchFailed
	}
	var data map[string]any
	if json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&data) != nil {
		return nil, ErrSearchFailed
	}
	results := jlist(data, "results")
	if results == nil {
		return nil, ErrSearchFailed
	}
	var out []Hit
	for _, it := range results {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		href := str(m, "url")
		if href == "" {
			href = str(m, "href")
		}
		if href == "" {
			continue
		}
		body := str(m, "content")
		if body == "" {
			body = str(m, "body")
		}
		out = append(out, Hit{Title: str(m, "title"), Href: href, Body: body})
		if len(out) >= n {
			break
		}
	}
	if len(out) == 0 && (len(results) > 0 || len(jlist(data, "unresponsive_engines")) > 0 || data["error"] != nil) {
		return nil, ErrSearchFailed
	}
	return out, nil
}
