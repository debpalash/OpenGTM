package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func httpServer(t *testing.T) (*streamHandler, *Server) {
	t.Helper()
	old := resolveToken
	resolveToken = fakeResolve
	t.Cleanup(func() { resolveToken = old })
	t.Setenv("OPENGTM_MCP_SSE_ALLOW_NONLOOPBACK", "")
	t.Setenv(envAllowedOrigins, "")
	t.Setenv(envAllowedHosts, "")
	d := Deps{Cfg: Config{RequireAuth: true}}
	s := NewServer(d, NewRegistry(nil, nil))
	return StreamableHTTPHandler(s, d).(*streamHandler), s
}

type hreq struct {
	method, auth, body string
	headers            map[string]string
	host               string
}

func (q hreq) do(h http.Handler) *httptest.ResponseRecorder {
	host := q.host
	if host == "" {
		host = "127.0.0.1:3101"
	}
	method := q.method
	if method == "" {
		method = "POST"
	}
	r := httptest.NewRequest(method, "http://"+host+"/mcp", strings.NewReader(q.body))
	if q.auth != "" {
		r.Header.Set("Authorization", q.auth)
	}
	for k, v := range q.headers {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

const initBody = `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}`

func TestHTTPInitializeNegotiatesVersionAndIssuesSession(t *testing.T) {
	h, _ := httpServer(t)
	for _, tc := range []struct{ asked, want string }{
		{"2025-03-26", "2025-03-26"},
		{"2025-06-18", "2025-06-18"},
		{"2024-11-05", "2024-11-05"},
		{"1999-01-01", supportedVersions[0]}, // unknown: the server answers with its latest
	} {
		body := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"` + tc.asked + `"}}`
		w := hreq{auth: "Bearer good-a", body: body}.do(h)
		if w.Code != 200 || w.Header().Get("Content-Type") != "application/json" {
			t.Fatalf("%s: %d %v", tc.asked, w.Code, w.Header())
		}
		var got struct {
			Result struct {
				ProtocolVersion string `json:"protocolVersion"`
			} `json:"result"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got.Result.ProtocolVersion != tc.want {
			t.Fatalf("%s: %s (%v)", tc.asked, w.Body.String(), err)
		}
		if w.Header().Get("Mcp-Session-Id") == "" {
			t.Fatalf("%s: no session id", tc.asked)
		}
	}
	// No params at all: still answers (latest) rather than failing.
	w := hreq{auth: "Bearer good-a", body: `{"jsonrpc":"2.0","id":1,"method":"initialize"}`}.do(h)
	if w.Code != 200 || !strings.Contains(w.Body.String(), supportedVersions[0]) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
}

func TestHTTPLegacyTransportsKeepFixedVersion(t *testing.T) {
	h, _ := sseServer(t) // the SSE handler must not negotiate
	w := post(h, "Bearer good-a", initBody)
	if !strings.Contains(w.Body.String(), `"2024-11-05"`) {
		t.Fatalf("sse initialize changed: %s", w.Body.String())
	}
}

func TestHTTPUnauthorizedAndAuthBeforeBodyRead(t *testing.T) {
	h, _ := httpServer(t)
	for _, c := range []struct{ auth, detail string }{
		{"", "missing MCP token"}, {"Basic abc", "missing MCP token"}, {"Bearer nope", "invalid MCP token"},
	} {
		w := hreq{auth: c.auth, body: initBody}.do(h)
		var got map[string]string
		_ = json.Unmarshal(w.Body.Bytes(), &got)
		if w.Code != 401 || w.Header().Get("WWW-Authenticate") != "Bearer" || got["detail"] != c.detail {
			t.Fatalf("%q: %d %s", c.auth, w.Code, w.Body.String())
		}
	}
	for _, m := range []string{"GET", "DELETE"} {
		if w := (hreq{method: m}).do(h); w.Code != 401 {
			t.Fatalf("%s without token: %d", m, w.Code)
		}
	}
	body := &countingBody{}
	r := httptest.NewRequest("POST", "http://127.0.0.1:3101/mcp", io.NopCloser(body))
	r.Header.Set("Authorization", "Bearer bad")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 401 || body.n.Load() != 0 {
		t.Fatalf("%d, body reads %d", w.Code, body.n.Load())
	}
}

func TestHTTPFailedAuthBudget(t *testing.T) {
	h, _ := httpServer(t)
	for i := 0; i < authFailureLimit; i++ {
		(hreq{auth: "Bearer bad", body: initBody}).do(h)
	}
	w := hreq{auth: "Bearer good-a", body: initBody}.do(h)
	if w.Code != 429 {
		t.Fatalf("over budget: %d", w.Code)
	}
}

func TestHTTPNotificationAndClientResponseAre202(t *testing.T) {
	h, _ := httpServer(t)
	for _, body := range []string{
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":9,"result":{}}`,
	} {
		w := hreq{auth: "Bearer good-a", body: body}.do(h)
		if w.Code != 202 || w.Body.Len() != 0 {
			t.Fatalf("%s: %d %q", body, w.Code, w.Body.String())
		}
	}
}

func TestHTTPListAndCall(t *testing.T) {
	h, _ := httpServer(t)
	w := hreq{auth: "bearer good-a", body: `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`}.do(h)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"find_leads"`) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	w = hreq{auth: "Bearer good-a", body: `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"nope","arguments":{}}}`}.do(h)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"isError": true`) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	w = hreq{auth: "Bearer good-a", body: `{not json`}.do(h)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "-32700") {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
}

func TestHTTPBatch(t *testing.T) {
	h, _ := httpServer(t)
	body := `[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/initialized"},{"jsonrpc":"2.0","id":2,"method":"ping"}]`
	w := hreq{auth: "Bearer good-a", body: body}.do(h)
	var got []map[string]any
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil || len(got) != 2 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	// A batch of notifications only is 202.
	w = hreq{auth: "Bearer good-a", body: `[{"jsonrpc":"2.0","method":"notifications/initialized"}]`}.do(h)
	if w.Code != 202 {
		t.Fatalf("%d", w.Code)
	}
	// Empty and oversize batches are invalid requests.
	w = hreq{auth: "Bearer good-a", body: `[]`}.do(h)
	if !strings.Contains(w.Body.String(), "-32600") {
		t.Fatalf("%s", w.Body.String())
	}
	big := "[" + strings.Repeat(`{"jsonrpc":"2.0","id":1,"method":"ping"},`, maxBatch) + `{"jsonrpc":"2.0","id":1,"method":"ping"}]`
	w = hreq{auth: "Bearer good-a", body: big}.do(h)
	if !strings.Contains(w.Body.String(), "-32600") {
		t.Fatalf("%s", w.Body.String())
	}
}

func TestHTTPSessionLifecycle(t *testing.T) {
	h, _ := httpServer(t)
	w := hreq{auth: "Bearer good-a", body: initBody}.do(h)
	sid := w.Header().Get("Mcp-Session-Id")
	if sid == "" {
		t.Fatal("no session")
	}
	ping := `{"jsonrpc":"2.0","id":2,"method":"ping"}`
	ok := map[string]string{"Mcp-Session-Id": sid}
	if w = (hreq{auth: "Bearer good-a", body: ping, headers: ok}).do(h); w.Code != 200 {
		t.Fatalf("valid session: %d", w.Code)
	}
	// No header at all is tolerated (stateless clients).
	if w = (hreq{auth: "Bearer good-a", body: ping}).do(h); w.Code != 200 {
		t.Fatalf("sessionless: %d", w.Code)
	}
	// Unknown id: 404 so the client re-initializes.
	if w = (hreq{auth: "Bearer good-a", body: ping, headers: map[string]string{"Mcp-Session-Id": "deadbeef"}}).do(h); w.Code != 404 {
		t.Fatalf("unknown session: %d", w.Code)
	}
	// A session belongs to the workspace that opened it.
	if w = (hreq{auth: "Bearer good-b", body: ping, headers: ok}).do(h); w.Code != 404 {
		t.Fatalf("cross-workspace session: %d", w.Code)
	}
	if w = (hreq{method: "DELETE", auth: "Bearer good-b", headers: ok}).do(h); w.Code != 404 {
		t.Fatalf("cross-workspace delete: %d", w.Code)
	}
	if w = (hreq{method: "DELETE", auth: "Bearer good-a"}).do(h); w.Code != 400 {
		t.Fatalf("delete without id: %d", w.Code)
	}
	if w = (hreq{method: "DELETE", auth: "Bearer good-a", headers: ok}).do(h); w.Code != 204 {
		t.Fatalf("delete: %d", w.Code)
	}
	if w = (hreq{auth: "Bearer good-a", body: ping, headers: ok}).do(h); w.Code != 404 {
		t.Fatalf("after delete: %d", w.Code)
	}
}

func TestHTTPSessionExpiresAndStoreIsBounded(t *testing.T) {
	st := newSessionStore()
	now := time.Now()
	st.nowF = func() time.Time { return now }
	c := Ctx{WorkspaceID: "a"}
	id := st.create(c)
	if !st.valid(id, c) {
		t.Fatal("fresh session invalid")
	}
	now = now.Add(sessionIdleTTL + time.Second)
	if st.valid(id, c) {
		t.Fatal("idle session survived its TTL")
	}
	for i := 0; i < maxSessions; i++ {
		if st.create(c) == "" {
			t.Fatalf("store refused session %d under the cap", i)
		}
	}
	if st.create(c) != "" {
		t.Fatal("store grew past its cap")
	}
}

func TestHTTPProtocolVersionHeader(t *testing.T) {
	h, _ := httpServer(t)
	ping := `{"jsonrpc":"2.0","id":2,"method":"ping"}`
	if w := (hreq{auth: "Bearer good-a", body: ping, headers: map[string]string{"MCP-Protocol-Version": "2025-06-18"}}).do(h); w.Code != 200 {
		t.Fatalf("supported: %d", w.Code)
	}
	if w := (hreq{auth: "Bearer good-a", body: ping, headers: map[string]string{"MCP-Protocol-Version": "2031-01-01"}}).do(h); w.Code != 400 {
		t.Fatalf("unsupported: %d", w.Code)
	}
}

func TestHTTPOriginAndHostValidation(t *testing.T) {
	h, _ := httpServer(t)
	ping := `{"jsonrpc":"2.0","id":2,"method":"ping"}`
	try := func(host, origin string) int {
		hd := map[string]string{}
		if origin != "" {
			hd["Origin"] = origin
		}
		return hreq{auth: "Bearer good-a", body: ping, headers: hd, host: host}.do(h).Code
	}
	if c := try("", ""); c != 200 {
		t.Fatalf("no origin: %d", c)
	}
	for _, o := range []string{"http://localhost:5173", "http://127.0.0.1:3000", "http://[::1]:8080"} {
		if c := try("", o); c != 200 {
			t.Fatalf("loopback origin %s: %d", o, c)
		}
	}
	for _, o := range []string{"https://evil.example", "null", "http://127.0.0.1.evil.example", "http://localhost.evil.example"} {
		if c := try("", o); c != 403 {
			t.Fatalf("origin %s: %d", o, c)
		}
	}
	// DNS rebinding: attacker name as Host, even with a matching Origin.
	if c := try("evil.example:3101", "http://evil.example:3101"); c != 403 {
		t.Fatalf("rebound host: %d", c)
	}
	// Allow-listed origin passes; a non-loopback Host needs the operator opt-in.
	t.Setenv(envAllowedOrigins, "https://app.example.com")
	if c := try("", "https://app.example.com"); c != 200 {
		t.Fatalf("allow-listed origin: %d", c)
	}
	if c := try("gtm.example.com", ""); c != 403 {
		t.Fatalf("host without opt-in: %d", c)
	}
	t.Setenv(envAllowedHosts, "gtm.example.com")
	if c := try("gtm.example.com", ""); c != 200 {
		t.Fatalf("allow-listed host: %d", c)
	}
	if c := try("gtm.example.com:8443", ""); c != 200 {
		t.Fatalf("allow-listed host with port: %d", c)
	}
	if c := try("other.example.com", ""); c != 403 {
		t.Fatalf("unlisted host: %d", c)
	}
	t.Setenv(envAllowedHosts, "")
	t.Setenv("OPENGTM_MCP_SSE_ALLOW_NONLOOPBACK", "true")
	if c := try("gtm.example.com", ""); c != 200 {
		t.Fatalf("non-loopback opt-in: %d", c)
	}
	// ... but an Origin is still checked.
	if c := try("gtm.example.com", "https://evil.example"); c != 403 {
		t.Fatalf("opt-in must not skip Origin: %d", c)
	}
}

func TestHTTPRoutingAndMethods(t *testing.T) {
	h, _ := httpServer(t)
	r := httptest.NewRequest("POST", "http://127.0.0.1:3101/message", strings.NewReader("{}"))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 404 {
		t.Fatalf("other path: %d", w.Code)
	}
	if w = (hreq{method: "PUT", auth: "Bearer good-a"}).do(h); w.Code != 405 || w.Header().Get("Allow") == "" {
		t.Fatalf("PUT: %d %v", w.Code, w.Header())
	}
}

func TestHTTPBodyCap413(t *testing.T) {
	h, _ := httpServer(t)
	if w := (hreq{auth: "Bearer good-a", body: strings.Repeat(" ", maxMessageBody+1)}).do(h); w.Code != 413 {
		t.Fatalf("%d", w.Code)
	}
}

func TestHTTPSSEAnswerWhenOnlyEventStreamAccepted(t *testing.T) {
	h, _ := httpServer(t)
	hd := map[string]string{"Accept": "text/event-stream"}
	w := hreq{auth: "Bearer good-a", body: `{"jsonrpc":"2.0","id":5,"method":"ping"}`, headers: hd}.do(h)
	if !strings.HasPrefix(w.Header().Get("Content-Type"), "text/event-stream") || !strings.HasPrefix(w.Body.String(), "event: message\ndata: {") || !strings.HasSuffix(w.Body.String(), "\n\n") {
		t.Fatalf("%v %q", w.Header(), w.Body.String())
	}
	// Both accepted (what the spec tells clients to send): JSON.
	hd["Accept"] = "application/json, text/event-stream"
	w = hreq{auth: "Bearer good-a", body: `{"jsonrpc":"2.0","id":5,"method":"ping"}`, headers: hd}.do(h)
	if w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("%v", w.Header())
	}
}

func TestHTTPCrossTenantTokenIsolation(t *testing.T) {
	h, s := httpServer(t)
	var seen atomic.Value
	s.Execute = func(_ context.Context, c Ctx, name string, _ Args) string {
		seen.Store(c.WorkspaceID)
		return "{}"
	}
	call := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"find_leads","arguments":{"workspace_id":"ws-b"}}}`
	for _, ws := range []string{"a", "b"} {
		(hreq{auth: "Bearer good-" + ws, body: call}).do(h)
		if seen.Load() != ws {
			t.Fatalf("token %s ran in %v", ws, seen.Load())
		}
	}
}

func TestHTTPGetStream(t *testing.T) {
	h, _ := httpServer(t)
	h.keepalive = 20 * time.Millisecond
	// Needs an Accept header.
	if w := (hreq{method: "GET", auth: "Bearer good-a"}).do(h); w.Code != 406 {
		t.Fatalf("no accept: %d", w.Code)
	}
	if w := (hreq{method: "GET", auth: "Bearer good-a", headers: map[string]string{"Accept": "text/event-stream", "Mcp-Session-Id": "nope"}}).do(h); w.Code != 404 {
		t.Fatalf("bad session: %d", w.Code)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+"/mcp", nil)
	req.Header.Set("Authorization", "Bearer good-a")
	req.Header.Set("Accept", "text/event-stream")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("%d %v", resp.StatusCode, resp.Header)
	}
	rd := bufio.NewReader(resp.Body)
	sawKeepalive := false
	for i := 0; i < 20 && !sawKeepalive; i++ {
		line, err := rd.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		sawKeepalive = strings.Contains(line, "keepalive")
	}
	if !sawKeepalive {
		t.Fatal("no keepalive comment")
	}
	cancel() // the handler must release its stream slot when the client leaves
	deadline := time.Now().Add(3 * time.Second)
	for len(h.streams) != 0 {
		if time.Now().After(deadline) {
			t.Fatal("stream slot not released")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestHTTPStreamSlotsAreBounded(t *testing.T) {
	h, _ := httpServer(t)
	for i := 0; i < maxOpenStreams; i++ {
		h.streams <- struct{}{}
	}
	w := hreq{method: "GET", auth: "Bearer good-a", headers: map[string]string{"Accept": "text/event-stream"}}.do(h)
	if w.Code != 503 {
		t.Fatalf("%d", w.Code)
	}
}

func TestListenHTTPRefusesNonLoopback(t *testing.T) {
	t.Setenv("OPENGTM_MCP_SSE_ALLOW_NONLOOPBACK", "")
	h, _ := httpServer(t)
	for _, host := range []string{"0.0.0.0", "10.1.2.3", "example.com", "::"} {
		if err := ListenHTTP(context.Background(), h, host, 0); err == nil || !strings.Contains(err.Error(), "non-loopback") {
			t.Fatalf("%s: %v", host, err)
		}
	}
}

func TestListenHTTPServesAndShutsDown(t *testing.T) {
	h, _ := httpServer(t)
	ctx, cancel := context.WithCancel(context.Background())
	errc := make(chan error, 1)
	go func() { errc <- ListenHTTP(ctx, h, "127.0.0.1", 0) }()
	time.Sleep(100 * time.Millisecond)
	cancel()
	select {
	case err := <-errc:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("did not shut down")
	}
}
