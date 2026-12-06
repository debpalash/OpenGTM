package mcp

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
)

// Streamable HTTP transport (MCP spec revisions 2025-03-26 and later): one
// endpoint, /mcp. POST carries JSON-RPC (JSON or a one-event SSE answer), GET
// opens the optional server-to-client stream, DELETE ends a session. Auth and
// capability checks are the SSE transport's: every request carries its own
// bearer token, resolved before the body is read.

const (
	// StreamableHTTPPath is the single MCP endpoint.
	StreamableHTTPPath = "/mcp"

	headerSessionID       = "Mcp-Session-Id"
	headerProtocolVersion = "Mcp-Protocol-Version"

	maxBatch          = 32
	maxSessions       = 4096
	sessionIdleTTL    = time.Hour
	maxOpenStreams    = 32
	streamKeepalive   = 25 * time.Second
	envAllowedOrigins = "OPENGTM_MCP_ALLOWED_ORIGINS"
	envAllowedHosts   = "OPENGTM_MCP_ALLOWED_HOSTS"
)

// supportedVersions are the protocol revisions this server speaks, newest
// first. The wire surface used here (tools, ping, notifications) is the same in
// all of them.
var supportedVersions = []string{"2025-06-18", "2025-03-26", protocolVersion}

// assumedVersion is the revision to assume when no version header is sent
// (spec: backwards compatibility rule for 2025-03-26).
const assumedVersion = "2025-03-26"

func versionSupported(v string) bool {
	for _, s := range supportedVersions {
		if s == v {
			return true
		}
	}
	return false
}

type initVersionKey struct{}

// initVersion is the protocolVersion an initialize answer carries: the
// negotiated one when the Streamable HTTP transport asked for negotiation,
// otherwise the fixed legacy value (stdio and SSE are byte-for-byte unchanged).
func initVersion(ctx context.Context, req request) string {
	if ctx.Value(initVersionKey{}) == nil {
		return protocolVersion
	}
	if v, ok := req.Params["protocolVersion"].(string); ok && versionSupported(v) {
		return v
	}
	return supportedVersions[0]
}

type session struct {
	workspace, token string
	last             time.Time
}

type sessionStore struct {
	mu   sync.Mutex
	m    map[string]*session
	nowF func() time.Time
}

func newSessionStore() *sessionStore {
	return &sessionStore{m: map[string]*session{}, nowF: time.Now}
}

// create registers a session bound to the caller's workspace and token. It
// returns "" when the store is full of live sessions (the client then simply
// runs sessionless, which the spec allows).
func (s *sessionStore) create(c Ctx) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.nowF()
	if len(s.m) >= maxSessions {
		for k, v := range s.m {
			if now.Sub(v.last) > sessionIdleTTL {
				delete(s.m, k)
			}
		}
		if len(s.m) >= maxSessions {
			return ""
		}
	}
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return ""
	}
	id := hex.EncodeToString(b[:])
	s.m[id] = &session{workspace: c.WorkspaceID, token: c.TokenID, last: now}
	return id
}

// valid reports whether id is a live session of this very caller, and touches it.
func (s *sessionStore) valid(id string, c Ctx) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	v := s.m[id]
	if v == nil {
		return false
	}
	now := s.nowF()
	if now.Sub(v.last) > sessionIdleTTL {
		delete(s.m, id)
		return false
	}
	if v.workspace != c.WorkspaceID || v.token != c.TokenID {
		return false
	}
	v.last = now
	return true
}

func (s *sessionStore) drop(id string, c Ctx) bool {
	if !s.valid(id, c) {
		return false
	}
	s.mu.Lock()
	delete(s.m, id)
	s.mu.Unlock()
	return true
}

type streamHandler struct {
	s        *Server
	d        Deps
	sem      chan struct{}
	streams  chan struct{}
	fail     *failLimiter
	sessions *sessionStore
	// keepalive is the idle comment interval of the GET stream.
	keepalive time.Duration
}

// StreamableHTTPHandler returns the HTTP handler for the Streamable HTTP
// transport (single endpoint /mcp).
func StreamableHTTPHandler(s *Server, d Deps) http.Handler {
	return &streamHandler{
		s: s, d: d,
		sem:       make(chan struct{}, maxConcurrentRequests),
		streams:   make(chan struct{}, maxOpenStreams),
		fail:      newFailLimiter(),
		sessions:  newSessionStore(),
		keepalive: streamKeepalive,
	}
}

func csvEnv(name string) []string {
	var out []string
	for _, p := range strings.Split(os.Getenv(name), ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

func inList(list []string, v string) bool {
	for _, x := range list {
		if strings.EqualFold(x, v) {
			return true
		}
	}
	return false
}

// originAllowed is the DNS-rebinding and cross-site defence (spec: servers MUST
// validate Origin). A request without Origin (a non-browser client) passes; a
// browser Origin must be loopback or listed in OPENGTM_MCP_ALLOWED_ORIGINS
// (exact scheme://host[:port]). Same-origin is deliberately not enough: a
// rebound attacker host is same-origin with itself.
func originAllowed(r *http.Request) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return true
	}
	if inList(csvEnv(envAllowedOrigins), strings.TrimRight(o, "/")) {
		return true
	}
	u, err := url.Parse(o)
	return err == nil && u.Host != "" && loopbackAddr(u.Hostname())
}

// hostAllowed: the Host must be loopback, listed in OPENGTM_MCP_ALLOWED_HOSTS,
// or (operator opted in to a non-loopback bind and listed no hosts) anything.
func hostAllowed(r *http.Request) bool {
	if loopbackAddr(hostnameOf(r.Host)) {
		return true
	}
	hosts := csvEnv(envAllowedHosts)
	if len(hosts) > 0 {
		return inList(hosts, r.Host) || inList(hosts, hostnameOf(r.Host))
	}
	return allowNonLoopback()
}

func (h *streamHandler) toolTimeout() time.Duration { return h.s.timeout() }

func (h *streamHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	defer func() {
		if rec := recover(); rec != nil && rec != http.ErrAbortHandler {
			slog.Error("mcp http handler panic", "panic", fmt.Sprint(rec))
			httpx.WriteJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal error"})
		}
	}()
	if r.URL.Path != StreamableHTTPPath {
		notFound(w)
		return
	}
	if !hostAllowed(r) {
		httpx.WriteJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden", "detail": "host not allowed"})
		return
	}
	if !originAllowed(r) {
		httpx.WriteJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden", "detail": "origin not allowed"})
		return
	}
	switch r.Method {
	case http.MethodPost, http.MethodGet, http.MethodDelete:
	default:
		methodNotAllowed(w, "GET, POST, DELETE")
		return
	}
	if r.Method == http.MethodGet {
		select {
		case h.streams <- struct{}{}:
			defer func() { <-h.streams }()
		default:
			w.Header().Set("Retry-After", "5")
			httpx.WriteJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "too many open streams"})
			return
		}
	} else {
		select {
		case h.sem <- struct{}{}:
			defer func() { <-h.sem }()
		default:
			w.Header().Set("Retry-After", "1")
			httpx.WriteJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "server busy"})
			return
		}
	}
	c, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	// A client that sends a protocol version header must send one we speak.
	if v := r.Header.Get(headerProtocolVersion); v != "" && !versionSupported(v) {
		httpx.WriteJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported protocol version", "detail": "supported: " + strings.Join(supportedVersions, ", ")})
		return
	}
	sid := r.Header.Get(headerSessionID)
	switch r.Method {
	case http.MethodPost:
		h.post(w, r, c, sid)
	case http.MethodGet:
		h.get(w, r, c, sid)
	case http.MethodDelete:
		if sid == "" {
			httpx.WriteJSON(w, http.StatusBadRequest, map[string]string{"error": "missing " + headerSessionID})
			return
		}
		if !h.sessions.drop(sid, c) {
			notFound(w)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

// authenticate is the SSE transport's check: failed-auth budget per peer, then
// the bearer token, before any body byte is read. It writes the refusal.
func (h *streamHandler) authenticate(w http.ResponseWriter, r *http.Request) (Ctx, bool) {
	ip := peerIP(r)
	if h.fail.blocked(ip) {
		w.Header().Set("Retry-After", "60")
		httpx.WriteJSON(w, http.StatusTooManyRequests, map[string]string{"error": "Rate limit exceeded: 30 per 1 minute"})
		return Ctx{}, false
	}
	tok, ok := BearerToken(r.Header.Get("Authorization"))
	if !ok {
		tok = ""
	}
	c, err := resolveToken(r.Context(), h.d, tok)
	if err == nil {
		return c, true
	}
	var ae *AuthError
	switch {
	case errors.As(err, &ae):
		h.fail.record(ip)
		w.Header().Set("WWW-Authenticate", "Bearer")
		httpx.WriteJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized", "detail": ae.Msg})
	case IsUnavailable(err):
		httpx.WriteJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "service unavailable"})
	default:
		slog.Error("mcp http auth failed", "err", err.Error())
		httpx.WriteJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal error"})
	}
	return Ctx{}, false
}

func acceptsToken(accept, tok string) bool {
	for _, part := range strings.Split(accept, ",") {
		mt := strings.TrimSpace(strings.SplitN(part, ";", 2)[0])
		if strings.EqualFold(mt, tok) || mt == "*/*" {
			return true
		}
	}
	return false
}

// rpcKind classifies one decoded message: a request (method + id), a
// notification (method, no id) or a client response (no method).
type rpcKind int

const (
	kindRequest rpcKind = iota
	kindNotification
	kindResponse
)

func classify(msg []byte) (kind rpcKind, method string) {
	var env struct {
		Method *string         `json:"method"`
		ID     json.RawMessage `json:"id"`
		Result json.RawMessage `json:"result"`
		Error  json.RawMessage `json:"error"`
	}
	if json.Unmarshal(msg, &env) != nil {
		return kindRequest, "" // let Handle produce the JSON-RPC error
	}
	if env.Method == nil {
		if env.Result != nil || env.Error != nil {
			return kindResponse, ""
		}
		return kindRequest, ""
	}
	if env.ID == nil {
		return kindNotification, *env.Method
	}
	return kindRequest, *env.Method
}

func (h *streamHandler) post(w http.ResponseWriter, r *http.Request, c Ctx, sid string) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxMessageBody))
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			httpx.WriteJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "request body too large"})
			return
		}
		httpx.WriteJSON(w, http.StatusBadRequest, map[string]string{"error": "could not read request body"})
		return
	}
	trimmed := bytes.TrimSpace(body)
	var msgs [][]byte
	batch := len(trimmed) > 0 && trimmed[0] == '['
	if batch {
		var parts []json.RawMessage
		if json.Unmarshal(trimmed, &parts) != nil || len(parts) == 0 || len(parts) > maxBatch {
			writeRPC(w, r, []byte(`{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid Request"}}`))
			return
		}
		for _, p := range parts {
			msgs = append(msgs, p)
		}
	} else {
		msgs = [][]byte{body}
	}

	// A session id, when present, must be a live one of this caller; initialize
	// is the only request allowed to omit it.
	isInit := false
	for _, m := range msgs {
		if k, method := classify(m); k == kindRequest && method == "initialize" {
			isInit = true
		}
	}
	if sid != "" && !isInit && !h.sessions.valid(sid, c) {
		notFound(w) // spec: unknown session -> 404, the client re-initializes
		return
	}

	ctx := context.WithValue(r.Context(), initVersionKey{}, true)
	var outs [][]byte
	for _, m := range msgs {
		kind, _ := classify(m)
		if kind == kindResponse {
			continue
		}
		resp, respond := h.s.Handle(ctx, c, m)
		if respond && kind != kindNotification {
			outs = append(outs, resp)
		}
	}
	if len(outs) == 0 {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	if isInit {
		if id := h.sessions.create(c); id != "" {
			w.Header().Set(headerSessionID, id)
		}
	}
	if batch {
		writeRPC(w, r, append(append([]byte("["), bytes.Join(outs, []byte(","))...), ']'))
		return
	}
	writeRPC(w, r, outs[0])
}

// writeRPC answers as JSON, or as a single SSE event when the client accepts
// only text/event-stream.
func writeRPC(w http.ResponseWriter, r *http.Request, payload []byte) {
	acc := r.Header.Get("Accept")
	if acc != "" && !acceptsToken(acc, "application/json") && acceptsToken(acc, "text/event-stream") {
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = fmt.Fprintf(w, "event: message\ndata: %s\n\n", payload)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(payload)
}

// get opens the optional server-to-client stream. This server never initiates
// messages, so the stream only carries keepalive comments until the client
// goes away or the server shuts down.
func (h *streamHandler) get(w http.ResponseWriter, r *http.Request, c Ctx, sid string) {
	if !acceptsToken(r.Header.Get("Accept"), "text/event-stream") {
		httpx.WriteJSON(w, http.StatusNotAcceptable, map[string]string{"error": "Accept must include text/event-stream"})
		return
	}
	if sid != "" && !h.sessions.valid(sid, c) {
		notFound(w)
		return
	}
	fl, ok := w.(http.Flusher)
	if !ok {
		methodNotAllowed(w, "POST, DELETE")
		return
	}
	rc := http.NewResponseController(w)
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, ": ok\n\n")
	fl.Flush()
	t := time.NewTicker(h.keepalive)
	defer t.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-t.C:
			// The server write deadline is sized for a tool call; extend it per tick.
			_ = rc.SetWriteDeadline(time.Now().Add(h.keepalive + 10*time.Second))
			if _, err := io.WriteString(w, ": keepalive\n\n"); err != nil {
				return
			}
			fl.Flush()
		}
	}
}

// ListenHTTP serves the Streamable HTTP handler on host:port until ctx is done.
// Non-loopback binds are refused unless OPENGTM_MCP_SSE_ALLOW_NONLOOPBACK=true
// (the same switch as the SSE transport).
func ListenHTTP(ctx context.Context, h http.Handler, host string, port int) error {
	if !loopbackAddr(host) && !allowNonLoopback() {
		return fmt.Errorf("mcp http: refusing non-loopback host %q (set OPENGTM_MCP_SSE_ALLOW_NONLOOPBACK=true to override)", host)
	}
	ln, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(port)))
	if err != nil {
		return err
	}
	kind := "loopback"
	if !loopbackAddr(host) {
		kind = "NON-LOOPBACK override"
	}
	fmt.Fprintf(os.Stderr, "OpenGTM MCP Streamable HTTP server on http://%s:%d%s (%s, bearer-auth)\n", host, port, StreamableHTTPPath, kind)
	return serveSSE(ctx, h, ln)
}
