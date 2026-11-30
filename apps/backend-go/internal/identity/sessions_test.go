package identity

import (
	"strings"
	"testing"
	"time"
)

func TestCleanDeviceLabel(t *testing.T) {
	for in, want := range map[string]string{
		"  Palash's iPhone  ":        "Palash's iPhone",
		"Pixel\u00a09\r\n\x00 Pro":   "Pixel\u00a09 Pro",
		"evil\u202egnp.exe":          "evilgnp.exe", // right-to-left override dropped
		"\u200b\t":                   "",
		strings.Repeat("é", 500):     strings.Repeat("é", 120),
		"bad \xff byte":              "bad  byte",
		"Büro-Laptop (Zürich) 日本語 📱": "Büro-Laptop (Zürich) 日本語 📱",
	} {
		if got := CleanDeviceLabel(in); got != want {
			t.Errorf("CleanDeviceLabel(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestDeviceFromUserAgent(t *testing.T) {
	for ua, want := range map[string]string{
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36":                         "Chrome on Windows",
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0":           "Edge on Windows",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15":                   "Safari on macOS",
		"Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0":                                                                  "Firefox on Linux",
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148":                           "iOS",
		"Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile":      "Chrome on Android",
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) OpenGTM/0.1.20 Chrome/140.0.0.0 Electron/38.0.0 Safari": "OpenGTM desktop on Windows",
		"curl/8.9.1": "",
		"":           "",
	} {
		if got := DeviceFromUserAgent(ua); got != want {
			t.Errorf("DeviceFromUserAgent(%q) = %q, want %q", ua, got, want)
		}
	}
}

func TestNewSessionParams(t *testing.T) {
	p := NewSession{UserID: 4, DeviceLabel: " Phone ", Platform: "IOS", TTL: 90 * time.Second, Refresh: true}.params()
	if p.DeviceLabel != "Phone" || p.Platform != "ios" || p.AuthMethod != "pwd" || p.RefreshGen != 1 || p.TtlSeconds != 90 || p.WorkspaceID.Valid {
		t.Fatalf("%+v", p)
	}
	p = NewSession{UserID: 4, Platform: "toaster", UserAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0", Workspace: "ws-1", AuthMethod: "sso"}.params()
	if p.DeviceLabel != "Firefox on Linux" || p.Platform != "unknown" || p.AuthMethod != "sso" || p.RefreshGen != 0 || p.WorkspaceID.String != "ws-1" {
		t.Fatalf("%+v", p)
	}
}
