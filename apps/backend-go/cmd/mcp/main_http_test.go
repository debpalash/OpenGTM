package main

import (
	"bytes"
	"context"
	"io"
	"strings"
	"testing"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
)

func TestParseHTTPTransport(t *testing.T) {
	for _, tc := range []struct {
		args []string
		on   bool
		port int
		ok   bool
	}{
		{nil, false, 0, true},
		{[]string{"--http"}, true, 3101, true},
		{[]string{"--http", "4000"}, true, 4000, true},
		{[]string{"--http", "abc"}, true, 3101, true},
		{[]string{"--http", "70000"}, false, 0, false},
		{[]string{"--sse", "3100"}, false, 0, true},
	} {
		on, port, err := parseHTTPTransport(tc.args)
		if (err == nil) != tc.ok || (tc.ok && (on != tc.on || port != tc.port)) {
			t.Errorf("%v: on=%v port=%d err=%v", tc.args, on, port, err)
		}
	}
}

func TestMainHTTPTransportChecksAndStarts(t *testing.T) {
	var out, errb bytes.Buffer
	var gotPort int
	old := startHTTP
	startHTTP = func(_ context.Context, _ config.MCP, _ func(string) string, _ string, port int, _ io.Writer) error {
		gotPort = port
		return nil
	}
	t.Cleanup(func() { startHTTP = old })
	if code := run([]string{"--http", "4100"}, env(map[string]string{"APP_ENV": "test"}), &out, &errb); code != 0 || gotPort != 4100 {
		t.Fatalf("code=%d port=%d err=%q", code, gotPort, errb.String())
	}
	// Same bind rules as SSE.
	errb.Reset()
	if code := run([]string{"--http"}, env(map[string]string{"APP_ENV": "test", "OPENGTM_MCP_SSE_HOST": "0.0.0.0"}), &out, &errb); code != 1 || !strings.Contains(errb.String(), "NONLOOPBACK") {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	errb.Reset()
	if code := run([]string{"--http", "--sse"}, env(map[string]string{"APP_ENV": "test"}), &out, &errb); code != 1 || !strings.Contains(errb.String(), "one of") {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	errb.Reset()
	if code := run([]string{"--http"}, env(map[string]string{"APP_ENV": "test", "OPENGTM_MCP_SSE_HOST": "0.0.0.0", "OPENGTM_MCP_SSE_ALLOW_NONLOOPBACK": "true", "MCP_REQUIRE_AUTH": "false"}), &out, &errb); code != 1 || !strings.Contains(errb.String(), "MCP_REQUIRE_AUTH") {
		t.Fatalf("keyless non-loopback: code=%d err=%q", code, errb.String())
	}
}
