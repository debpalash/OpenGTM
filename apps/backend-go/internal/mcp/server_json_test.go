package mcp

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
)

// TestServerJSONMatchesRelease keeps the MCP Registry manifest at the repo root
// honest: valid JSON, the release version, a remote Streamable HTTP entry whose
// path is the one the transport serves, and a secret Authorization header.
func TestServerJSONMatchesRelease(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "server.json"))
	if err != nil {
		t.Skipf("server.json not available: %v", err)
	}
	var sj struct {
		Name        string `json:"name"`
		Description string `json:"description"`
		Version     string `json:"version"`
		Remotes     []struct {
			Type    string `json:"type"`
			URL     string `json:"url"`
			Headers []struct {
				Name     string `json:"name"`
				IsSecret bool   `json:"isSecret"`
			} `json:"headers"`
		} `json:"remotes"`
		Packages []any `json:"packages"`
	}
	if err := json.Unmarshal(b, &sj); err != nil {
		t.Fatal(err)
	}
	if sj.Version != config.ReleaseVersion {
		t.Errorf("server.json version %q, release %q", sj.Version, config.ReleaseVersion)
	}
	if !strings.HasPrefix(sj.Name, "io.github.") || len(sj.Description) == 0 || len(sj.Description) > 100 {
		t.Errorf("name %q / description length %d", sj.Name, len(sj.Description))
	}
	if len(sj.Remotes) != 1 || sj.Remotes[0].Type != "streamable-http" || !strings.HasSuffix(sj.Remotes[0].URL, StreamableHTTPPath) {
		t.Fatalf("remotes %+v", sj.Remotes)
	}
	if h := sj.Remotes[0].Headers; len(h) != 1 || h[0].Name != "Authorization" || !h[0].IsSecret {
		t.Errorf("headers %+v", h)
	}
	if len(sj.Packages) != 0 {
		t.Errorf("a self-hosted remote server must not list packages")
	}
}
