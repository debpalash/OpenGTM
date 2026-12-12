package firmo

import "testing"

func TestWikidataWebsiteRank(t *testing.T) {
	statement := func(rank, site string) any {
		return map[string]any{
			"rank":     rank,
			"mainsnak": map[string]any{"datavalue": map[string]any{"value": site}},
		}
	}
	const regional = "https://fr.example.org"
	const corporate = "https://example.org"
	normal := statement("normal", regional)
	preferred := statement("preferred", corporate)
	deprecated := statement("deprecated", "https://old.example.org")
	for _, tc := range []struct {
		name   string
		claims []any
		want   string
	}{
		{"regional before corporate", []any{normal, preferred}, corporate},
		{"first among preferred", []any{preferred, statement("preferred", regional)}, corporate},
		{"missing preferred value", []any{deprecated, normal, statement("preferred", "")}, regional},
		{"only deprecated", []any{deprecated}, ""},
	} {
		if got := wdWebsite(tc.claims); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}
