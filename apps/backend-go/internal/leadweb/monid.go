package leadweb

import (
	"context"
	"encoding/json"
	"strings"
	"unicode/utf8"
)

func monidSearch(ctx context.Context, e *KeyedEngines, query string, n int) []Hit {
	if n <= 0 || strings.TrimSpace(query) == "" || !utf8.ValidString(query) || utf8.RuneCountInString(query) > 400 {
		return nil
	}
	n = min(n, 20)
	endpoint := "https://api.monid.ai/v1/run"
	if override := e.Endpoints["monid"]; override != "" {
		endpoint = override
	}
	_, raw, err := postProvider(ctx, e.hc, providerRequest{
		endpoint: endpoint, key: e.cfg.MonidKey, timeout: e.cfg.EngineTimeout,
		accept: "application/json", maxBytes: 2 << 20,
		body: map[string]any{"provider": "tavily", "endpoint": "/search", "input": map[string]any{
			"query": query, "max_results": n, "search_depth": "basic", "include_answer": false, "include_raw_content": false,
		}},
	})
	if err != nil {
		return nil
	}
	// Monid can complete a run even when the underlying provider failed.
	var run struct {
		Status           string
		ProviderResponse struct{ HTTPStatus int }
		Output           struct {
			Results []struct{ Title, URL, Content string }
		}
	}
	if json.Unmarshal(raw, &run) != nil || run.Status != "COMPLETED" || run.ProviderResponse.HTTPStatus != 200 {
		return nil
	}
	var hits []Hit
	for _, row := range run.Output.Results {
		if !publicPageURL(row.URL) {
			continue
		}
		hits = append(hits, Hit{Title: row.Title, Href: row.URL, Body: row.Content})
		if len(hits) == n {
			break
		}
	}
	return hits
}
