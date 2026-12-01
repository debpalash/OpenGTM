//go:build integration

package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/auth"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/contract"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/identity"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/testpg"
)

// Device sessions over HTTP: sign-in records one, its tokens die with it, and the /auth/sessions routes list and
// revoke the caller's own. Fixtures under testdata/contract/sessions are recorded from these handlers (the FastAPI
// reference has no such routes): CONTRACT_RECORD=1 rewrites them, see testdata/contract/README.md.

type sessEnv struct {
	env
	exec func(sql string, args ...any)
	// recordedPath rewrites a request path before it is written to a fixture (generated ids).
	recordedPath func(string) string
}

func newSessEnv(t *testing.T, grace time.Duration) sessEnv {
	t.Helper()
	pool := testpg.NewAppPool(t, 6)
	st := identity.NewStore(pool)
	r := httpx.NewRouter()
	d := Deps{Pool: pool, Signer: testSigner, Identity: st, Config: config.APIConfig{RefreshReuseGrace: grace}}
	RegisterAuth(r, d)
	RegisterUsers(r, d)
	return sessEnv{env: env{h: r.Handler(), st: st, pool: pool}, exec: func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(context.Background(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}}
}

func withToken(tok string) map[string]string {
	return map[string]string{"Authorization": "Bearer " + tok}
}

type tokens struct{ access, refresh string }

func (e sessEnv) signIn(t *testing.T, user, pw string, device ...string) tokens {
	t.Helper()
	kv := []string{"username", user, "password", pw}
	if len(device) == 2 {
		kv = append(kv, "device_label", device[0], "device_platform", device[1])
	}
	rec, _ := e.do("POST", "/auth/token", formCT, form(kv...), nil)
	var m map[string]string
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &m) != nil {
		t.Fatalf("sign in %s: %d %s", user, rec.Code, rec.Body.String())
	}
	return tokens{m["access_token"], m["refresh_token"]}
}

func (e sessEnv) renew(t *testing.T, refresh string) (tokens, int) {
	t.Helper()
	rec, _ := e.do("POST", "/auth/refresh", "application/json", `{"refresh_token":"`+refresh+`"}`, nil)
	var m map[string]string
	_ = json.Unmarshal(rec.Body.Bytes(), &m)
	return tokens{m["access_token"], m["refresh_token"]}, rec.Code
}

type listedSession struct {
	ID          string  `json:"id"`
	DeviceLabel string  `json:"device_label"`
	Platform    string  `json:"platform"`
	AuthMethod  string  `json:"auth_method"`
	WorkspaceID *string `json:"workspace_id"`
	Current     bool    `json:"current"`
}

func (e sessEnv) sessions(t *testing.T, access string) []listedSession {
	t.Helper()
	rec, _ := e.do("GET", "/auth/sessions", "", "", withToken(access))
	var out struct {
		Sessions []listedSession `json:"sessions"`
	}
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
		t.Fatalf("list: %d %s", rec.Code, rec.Body.String())
	}
	return out.Sessions
}

func (e sessEnv) status(method, path string, hdr map[string]string) int {
	rec, _ := e.do(method, path, "", "", hdr)
	return rec.Code
}

func sessionID(t *testing.T, tok string) string {
	t.Helper()
	c, err := testSigner.ParseAny(tok)
	if err != nil || c.SessionID == "" {
		t.Fatalf("token carries no session: %+v %v", c, err)
	}
	return c.SessionID
}

// check compares a response with its recorded fixture under sessions/, or records it when CONTRACT_RECORD=1.
func (e sessEnv) check(t *testing.T, name, method, path, ctype, body string, hdr map[string]string, opts ...contract.Option) contract.Resp {
	t.Helper()
	return e.checkIn(t, "sessions", name, method, path, ctype, body, hdr, opts...)
}

// checkIn is check for the fixture area (directory) area. The recorded request path is the one sent, so a path
// holding a generated id is recorded through recordedPath.
func (e sessEnv) checkIn(t *testing.T, area, name, method, path, ctype, body string, hdr map[string]string, opts ...contract.Option) contract.Resp {
	t.Helper()
	_, got := e.do(method, path, ctype, body, hdr)
	if os.Getenv("CONTRACT_RECORD") != "1" {
		contract.AssertEqual(t, got, contract.Load(t, area+"/"+name).Response, opts...)
		return got
	}
	if e.recordedPath != nil {
		path = e.recordedPath(path)
	}
	reqHeaders := map[string]string{}
	if ctype != "" {
		reqHeaders["Content-Type"] = ctype
	}
	if hdr["Authorization"] != "" {
		reqHeaders["Authorization"] = "<redacted>"
	}
	var reqBody any
	switch {
	case ctype == "application/json":
		_ = json.Unmarshal([]byte(body), &reqBody)
	case body != "":
		reqBody = body
	}
	redact(reqBody)
	var respBody any
	if len(got.Body) > 0 {
		_ = json.Unmarshal(got.Body, &respBody)
		redact(respBody)
	}
	respHeaders := map[string]string{}
	for k, v := range got.Headers {
		respHeaders[strings.ToLower(k)] = v
	}
	fx := map[string]any{
		"request":  map[string]any{"method": method, "path": path, "headers": reqHeaders, "body": reqBody},
		"response": map[string]any{"status": got.Status, "headers": respHeaders, "body": respBody},
	}
	var raw bytes.Buffer
	enc := json.NewEncoder(&raw)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(fx); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join("..", "..", "testdata", "contract", area)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name+".json"), raw.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	return got
}

// redact replaces issued and presented tokens, as the FastAPI recorder does.
func redact(v any) {
	if m, ok := v.(map[string]any); ok {
		for _, k := range []string{"access_token", "refresh_token", "claim_token", "code"} {
			if _, has := m[k]; has {
				m[k] = "<redacted>"
			}
		}
	}
}

func TestSessionRoutesMatchFixtures(t *testing.T) {
	e := newSessEnv(t, time.Minute)
	e.seedPW(t, "alice", "alice-pass-1", true)
	e.seedPW(t, "bob", "bob-pass-1", true)

	phoneForm := form("username", "alice", "password", "alice-pass-1", "device_label", "Alice's iPhone", "device_platform", "ios")
	e.check(t, "token_with_device", "POST", "/auth/token", formCT, phoneForm, nil, contract.IgnoreShapeOf("$.access_token", "$.refresh_token"))
	laptop := e.signIn(t, "alice", "alice-pass-1", "Chrome on Windows", "web")
	phone := e.signIn(t, "alice", "alice-pass-1", "Alice's iPhone", "ios")
	bob := e.signIn(t, "bob", "bob-pass-1")
	e.exec(`UPDATE auth_sessions SET revoked_at = now() WHERE id <> ALL($1) AND user_id = (SELECT id FROM users WHERE username = 'alice')`,
		[]string{sessionID(t, laptop.access), sessionID(t, phone.access)})

	generated := func(i string) []string {
		p := "$.sessions[" + i + "]."
		return []string{p + "id", p + "created_at", p + "last_used_at", p + "expires_at"}
	}
	e.check(t, "list_ok", "GET", "/auth/sessions", "", "", withToken(laptop.access),
		contract.IgnoreShapeOf(append(generated("0"), generated("1")...)...))
	e.check(t, "list_no_token", "GET", "/auth/sessions", "", "", nil)

	e.check(t, "revoke_unknown_404", "DELETE", "/auth/sessions/00000000-0000-0000-0000-000000000000", "", "", withToken(laptop.access))
	// Another user's session id answers exactly like an unknown one. The path is recorded with a placeholder.
	_, foreign := e.do("DELETE", "/auth/sessions/"+sessionID(t, bob.access), "", "", withToken(laptop.access))
	if os.Getenv("CONTRACT_RECORD") != "1" {
		contract.AssertEqual(t, foreign, contract.Load(t, "sessions/revoke_unknown_404").Response)
	}

	_, got := e.do("DELETE", "/auth/sessions/"+sessionID(t, phone.access), "", "", withToken(laptop.access))
	if got.Status != http.StatusNoContent || len(got.Body) != 0 {
		t.Fatalf("revoke: %d %s", got.Status, got.Body)
	}
	e.check(t, "revoked_access_token_401", "GET", "/auth/me", "", "", withToken(phone.access))
	e.check(t, "revoked_refresh_token_401", "POST", "/auth/refresh", "application/json", `{"refresh_token":"`+phone.refresh+`"}`, nil)

	e.signIn(t, "alice", "alice-pass-1", "Alice's iPad", "ios")
	e.check(t, "revoke_others_ok", "POST", "/auth/sessions/revoke-others", "", "", withToken(laptop.access))
	e.check(t, "logout_204", "POST", "/auth/logout", "application/json", `{"refresh_token":"`+laptop.refresh+`"}`, withToken(laptop.access))
	e.check(t, "logout_without_tokens_204", "POST", "/auth/logout", "", "", nil)
	if e.status("GET", "/auth/me", withToken(bob.access)) != 200 {
		t.Fatal("another user's session ended")
	}
}

func TestSignInRecordsTheDeviceAndListsCurrentFirst(t *testing.T) {
	e := newSessEnv(t, 0)
	e.seedPW(t, "sess-device", "pw-1", true)
	first := e.signIn(t, "sess-device", "pw-1", "  Büro-Laptop\x00\n ", "desktop")
	second := e.signIn(t, "sess-device", "pw-1", strings.Repeat("x", 400), "toaster")
	rec, _ := e.do("POST", "/auth/token", formCT, form("username", "sess-device", "password", "pw-1"),
		map[string]string{"User-Agent": "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"})
	if rec.Code != 200 {
		t.Fatal(rec.Code)
	}
	list := e.sessions(t, second.access)
	if len(list) != 3 || !list[0].Current || list[0].ID != sessionID(t, second.access) || list[1].Current || list[2].Current {
		t.Fatalf("list: %+v", list)
	}
	by := map[string]listedSession{}
	for _, s := range list {
		by[s.ID] = s
	}
	if s := by[sessionID(t, first.access)]; s.DeviceLabel != "Büro-Laptop" || s.Platform != "desktop" || s.AuthMethod != "pwd" || s.WorkspaceID != nil {
		t.Fatalf("first: %+v", s)
	}
	if s := list[0]; len(s.DeviceLabel) != 120 || s.Platform != "unknown" {
		t.Fatalf("second: %+v", s)
	}
	var fromUA bool
	for _, s := range list {
		fromUA = fromUA || s.DeviceLabel == "Firefox on Linux"
	}
	if !fromUA {
		t.Fatalf("no label derived from the User-Agent: %+v", list)
	}
	// Access and refresh token of one sign-in belong to the same session; the response shape is unchanged.
	if sessionID(t, first.access) != sessionID(t, first.refresh) {
		t.Fatal("access and refresh token name different sessions")
	}
}

func TestRevokedSessionLosesAccessAtItsNextRequest(t *testing.T) {
	e := newSessEnv(t, time.Minute)
	e.seedPW(t, "sess-revoke", "pw-1", true)
	laptop, phone := e.signIn(t, "sess-revoke", "pw-1"), e.signIn(t, "sess-revoke", "pw-1")
	if e.status("GET", "/auth/me", withToken(phone.access)) != 200 {
		t.Fatal("phone not signed in")
	}
	if code := e.status("DELETE", "/auth/sessions/"+sessionID(t, phone.access), withToken(laptop.access)); code != 204 {
		t.Fatalf("revoke: %d", code)
	}
	for _, path := range []string{"/auth/me", "/auth/sessions"} {
		rec, _ := e.do("GET", path, "", "", withToken(phone.access))
		if rec.Code != 401 || rec.Header().Get("WWW-Authenticate") != "Bearer" {
			t.Fatalf("%s with a revoked session: %d %s", path, rec.Code, rec.Body.String())
		}
	}
	if _, code := e.renew(t, phone.refresh); code != 401 {
		t.Fatalf("refresh with a revoked session: %d", code)
	}
	// Revoking it again, from either side, finds nothing.
	if code := e.status("DELETE", "/auth/sessions/"+sessionID(t, phone.access), withToken(laptop.access)); code != 404 {
		t.Fatalf("second revoke: %d", code)
	}
	if e.status("GET", "/auth/me", withToken(laptop.access)) != 200 {
		t.Fatal("the revoking session lost access")
	}
	if list := e.sessions(t, laptop.access); len(list) != 1 || !list[0].Current {
		t.Fatalf("list after revoke: %+v", list)
	}
	// The same check guards query-token authentication (event streams, sockets).
	if _, err := identity.AuthenticateQueryToken(testSigner, e.st, phone.access, false); err == nil {
		t.Fatal("query-token authentication accepted a revoked session")
	}
	if _, err := identity.AuthenticateQueryToken(testSigner, e.st, laptop.access, false); err != nil {
		t.Fatalf("query-token authentication refused a live session: %v", err)
	}
}

func TestSessionsOfAnotherUserAreNotFound(t *testing.T) {
	e := newSessEnv(t, 0)
	e.seedPW(t, "sess-iso-a", "pw-1", true)
	e.seedPW(t, "sess-iso-b", "pw-1", true)
	a, b := e.signIn(t, "sess-iso-a", "pw-1"), e.signIn(t, "sess-iso-b", "pw-1")
	rec, _ := e.do("DELETE", "/auth/sessions/"+sessionID(t, b.access), "", "", withToken(a.access))
	if rec.Code != 404 || rec.Body.String() != `{"detail":"Session not found"}` {
		t.Fatalf("got %d %s", rec.Code, rec.Body.String())
	}
	for _, s := range e.sessions(t, a.access) {
		if s.ID == sessionID(t, b.access) {
			t.Fatal("another user's session is listed")
		}
	}
	rec, _ = e.do("POST", "/auth/sessions/revoke-others", "", "", withToken(a.access))
	if rec.Code != 200 || rec.Body.String() != `{"revoked":0}` {
		t.Fatalf("revoke others: %d %s", rec.Code, rec.Body.String())
	}
	if e.status("GET", "/auth/me", withToken(b.access)) != 200 {
		t.Fatal("another user's session was revoked")
	}
}

func TestRevokeOthersKeepsOnlyTheCaller(t *testing.T) {
	e := newSessEnv(t, 0)
	e.seedPW(t, "sess-others", "pw-1", true)
	keep := e.signIn(t, "sess-others", "pw-1")
	gone := []tokens{e.signIn(t, "sess-others", "pw-1"), e.signIn(t, "sess-others", "pw-1")}
	rec, _ := e.do("POST", "/auth/sessions/revoke-others", "", "", withToken(keep.access))
	if rec.Code != 200 || rec.Body.String() != `{"revoked":2}` {
		t.Fatalf("got %d %s", rec.Code, rec.Body.String())
	}
	for _, g := range gone {
		if e.status("GET", "/auth/me", withToken(g.access)) != 401 {
			t.Fatal("another session survived")
		}
	}
	if next, code := e.renew(t, keep.refresh); code != 200 || e.status("GET", "/auth/me", withToken(next.access)) != 200 {
		t.Fatalf("the caller's own session did not survive: %d", code)
	}
}

func TestLogoutRevokesTheSession(t *testing.T) {
	e := newSessEnv(t, 0)
	e.seedPW(t, "sess-logout", "pw-1", true)
	for name, send := range map[string]func(tk tokens) (string, map[string]string){
		"refresh token in the body": func(tk tokens) (string, map[string]string) { return `{"refresh_token":"` + tk.refresh + `"}`, nil },
		"access token as bearer":    func(tk tokens) (string, map[string]string) { return "", withToken(tk.access) },
		"both": func(tk tokens) (string, map[string]string) {
			return `{"refresh_token":"` + tk.refresh + `"}`, withToken(tk.access)
		},
	} {
		tk, other := e.signIn(t, "sess-logout", "pw-1"), e.signIn(t, "sess-logout", "pw-1")
		body, hdr := send(tk)
		rec, _ := e.do("POST", "/auth/logout", "application/json", body, hdr)
		if rec.Code != 204 || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: %d", name, rec.Code)
		}
		if e.status("GET", "/auth/me", withToken(tk.access)) != 401 {
			t.Fatalf("%s: access token still works", name)
		}
		if _, code := e.renew(t, tk.refresh); code != 401 {
			t.Fatalf("%s: refresh token still works", name)
		}
		if e.status("GET", "/auth/me", withToken(other.access)) != 200 {
			t.Fatalf("%s: signing out ended another device", name)
		}
	}
	// Nothing to end: still 204, and an access token is never accepted where the refresh token belongs.
	tk := e.signIn(t, "sess-logout", "pw-1")
	for _, body := range []string{``, `{}`, `not json`, `{"refresh_token":"garbage"}`, `{"refresh_token":5}`, `{"refresh_token":"` + tk.access + `"}`} {
		if rec, _ := e.do("POST", "/auth/logout", "application/json", body, nil); rec.Code != 204 {
			t.Fatalf("logout %q: %d", body, rec.Code)
		}
	}
	if e.status("GET", "/auth/me", withToken(tk.access)) != 200 {
		t.Fatal("an access token in the body signed the session out")
	}
}

func TestRefreshRotatesAndAReplayedTokenEndsTheSession(t *testing.T) {
	e := newSessEnv(t, time.Minute)
	e.seedPW(t, "sess-rot", "pw-1", true)
	first := e.signIn(t, "sess-rot", "pw-1")
	second, code := e.renew(t, first.refresh)
	if code != 200 || second.refresh == first.refresh || sessionID(t, second.refresh) != sessionID(t, first.refresh) {
		t.Fatalf("rotation: %d", code)
	}
	if c, _ := testSigner.ParseAny(second.refresh); c.Gen != 2 {
		t.Fatalf("generation after one refresh: %d", c.Gen)
	}
	// Within the grace period the replaced token is a second tab or a lost response: it gets the newest generation.
	again, code := e.renew(t, first.refresh)
	if c, _ := testSigner.ParseAny(again.refresh); code != 200 || c.Gen != 2 {
		t.Fatalf("grace: %d gen %d", code, c.Gen)
	}
	third, code := e.renew(t, second.refresh)
	if code != 200 {
		t.Fatalf("second rotation: %d", code)
	}
	// Two generations back is never in the grace period.
	if _, code := e.renew(t, first.refresh); code != 401 {
		t.Fatalf("replay of generation 1 at generation 3: %d", code)
	}
	if _, code := e.renew(t, third.refresh); code != 401 {
		t.Fatalf("newest token after a replay: %d", code)
	}
	if e.status("GET", "/auth/me", withToken(third.access)) != 401 {
		t.Fatal("access token outlived the session ended by a replay")
	}
}

func TestRefreshWithoutGraceIsStrictlySingleUse(t *testing.T) {
	e := newSessEnv(t, 0)
	e.seedPW(t, "sess-strict", "pw-1", true)
	first := e.signIn(t, "sess-strict", "pw-1")
	e.exec(`UPDATE auth_sessions SET rotated_at = now() - interval '1 second' WHERE id = $1`, sessionID(t, first.access))
	second, code := e.renew(t, first.refresh)
	if code != 200 {
		t.Fatal(code)
	}
	e.exec(`UPDATE auth_sessions SET rotated_at = now() - interval '1 second' WHERE id = $1`, sessionID(t, first.access))
	if _, code := e.renew(t, first.refresh); code != 401 {
		t.Fatalf("replay: %d", code)
	}
	if _, code := e.renew(t, second.refresh); code != 401 {
		t.Fatalf("after replay: %d", code)
	}
}

// A refresh token issued before the upgrade (no session claim) is exchanged for a session once.
func TestLegacyRefreshTokenIsAdoptedOnce(t *testing.T) {
	e := newSessEnv(t, time.Minute)
	e.seedPW(t, "sess-legacy-http", "pw-1", true)
	legacy, _ := testSigner.Refresh("sess-legacy-http", []string{"pwd"})
	got, code := e.renew(t, legacy)
	if code != 200 {
		t.Fatalf("legacy refresh: %d", code)
	}
	sid := sessionID(t, got.refresh)
	if list := e.sessions(t, got.access); len(list) != 1 || list[0].ID != sid || !list[0].Current {
		t.Fatalf("adopted session not listed: %+v", list)
	}
	if again, code := e.renew(t, legacy); code != 200 || sessionID(t, again.refresh) != sid {
		t.Fatalf("legacy token inside the grace period: %d", code)
	}
	e.exec(`UPDATE auth_sessions SET created_at = now() - interval '2 minutes' WHERE id = $1`, sid)
	if _, code := e.renew(t, legacy); code != 401 {
		t.Fatalf("legacy token replayed after the grace period: %d", code)
	}
	if e.status("GET", "/auth/me", withToken(got.access)) != 401 {
		t.Fatal("session adopted from a replayed legacy token survived")
	}
	// A legacy access token is tied to no session and works until it expires.
	access, _ := testSigner.Access("sess-legacy-http", []string{"pwd"})
	if e.status("GET", "/auth/me", withToken(access)) != 200 {
		t.Fatal("legacy access token refused")
	}
	if list := e.sessions(t, access); len(list) != 0 {
		t.Fatalf("list for a legacy access token: %+v", list)
	}
}

// A forged or tampered session claim never yields a token: the session must exist, be the subject's and match
// the token's scope.
func TestRefreshRefusesTokensThatDoNotMatchTheirSession(t *testing.T) {
	e := newSessEnv(t, time.Minute)
	e.seedPW(t, "sess-forge-a", "pw-1", true)
	e.seedPW(t, "sess-forge-b", "pw-1", true)
	a := e.signIn(t, "sess-forge-a", "pw-1")
	sid := sessionID(t, a.refresh)
	otherUser, _ := testSigner.SessionRefresh("sess-forge-b", []string{"pwd"}, "", sid, 1)
	scoped, _ := testSigner.SessionRefresh("sess-forge-a", []string{"sso"}, "ws-elsewhere", sid, 1)
	unknown, _ := testSigner.SessionRefresh("sess-forge-a", []string{"pwd"}, "", "no-such-session", 1)
	future, _ := testSigner.SessionRefresh("sess-forge-a", []string{"pwd"}, "", sid, 9)
	for name, tok := range map[string]string{"other user": otherUser, "other scope": scoped, "unknown session": unknown} {
		if _, code := e.renew(t, tok); code != 401 {
			t.Errorf("%s: %d", name, code)
		}
	}
	if _, code := e.renew(t, a.refresh); code != 200 {
		t.Fatalf("the owner's token stopped working after foreign attempts: %d", code)
	}
	if _, code := e.renew(t, future); code != 401 {
		t.Errorf("unissued generation: %d", code)
	}
}

func TestExpiredSessionIsRefusedAndNotListed(t *testing.T) {
	e := newSessEnv(t, 0)
	e.seedPW(t, "sess-exp", "pw-1", true)
	live, dead := e.signIn(t, "sess-exp", "pw-1"), e.signIn(t, "sess-exp", "pw-1")
	e.exec(`UPDATE auth_sessions SET expires_at = now() - interval '1 second' WHERE id = $1`, sessionID(t, dead.access))
	if e.status("GET", "/auth/me", withToken(dead.access)) != 401 {
		t.Fatal("expired session accepted")
	}
	if _, code := e.renew(t, dead.refresh); code != 401 {
		t.Fatalf("expired session refreshed: %d", code)
	}
	if list := e.sessions(t, live.access); len(list) != 1 {
		t.Fatalf("expired session listed: %+v", list)
	}
	if e.status("DELETE", "/auth/sessions/"+sessionID(t, dead.access), withToken(live.access)) != 404 {
		t.Fatal("expired session could be revoked")
	}
}

// A session signed in through a workspace's SSO sees and revokes only sessions of that workspace's scope.
func TestSSOScopedSessionReachesOnlyItsOwnScope(t *testing.T) {
	e := newSessEnv(t, 0)
	e.seedPW(t, "sess-sso", "pw-1", true)
	u, _ := e.st.ByUsername(context.Background(), "sess-sso")
	ws := "ws-sess-http"
	e.exec(`INSERT INTO workspaces (id, name, slug) VALUES ($1::varchar, $1::text, $1::text) ON CONFLICT DO NOTHING`, ws)
	t.Cleanup(func() { e.exec(`DELETE FROM workspaces WHERE id = $1`, ws) })
	password := e.signIn(t, "sess-sso", "pw-1")
	mk := func() (string, string) {
		s, err := e.st.CreateSession(context.Background(), identity.NewSession{UserID: u.ID, Workspace: ws, AuthMethod: "sso", TTL: time.Hour})
		if err != nil {
			t.Fatal(err)
		}
		tok, _ := testSigner.SessionAccess("sess-sso", []string{"sso"}, ws, s.ID)
		return tok, s.ID
	}
	sso, ssoID := mk()
	_, otherSSOID := mk()
	list := e.sessions(t, sso)
	if len(list) != 2 || list[0].ID != ssoID || list[0].WorkspaceID == nil || *list[0].WorkspaceID != ws || list[0].AuthMethod != "sso" {
		t.Fatalf("scoped list: %+v", list)
	}
	if code := e.status("DELETE", "/auth/sessions/"+sessionID(t, password.access), withToken(sso)); code != 404 {
		t.Fatalf("scoped session revoked a password session: %d", code)
	}
	rec, _ := e.do("POST", "/auth/sessions/revoke-others", "", "", withToken(sso))
	if rec.Code != 200 || rec.Body.String() != `{"revoked":1}` {
		t.Fatalf("scoped revoke others: %d %s", rec.Code, rec.Body.String())
	}
	if e.status("GET", "/auth/me", withToken(password.access)) != 200 {
		t.Fatal("password session ended by an SSO session")
	}
	// The password session, which the user holds in every workspace, sees and may end all of them.
	if list := e.sessions(t, password.access); len(list) != 2 {
		t.Fatalf("unscoped list: %+v", list)
	}
	if code := e.status("DELETE", "/auth/sessions/"+ssoID, withToken(password.access)); code != 204 {
		t.Fatalf("unscoped revoke of an SSO session: %d", code)
	}
	if code := e.status("DELETE", "/auth/sessions/"+otherSSOID, withToken(password.access)); code != 404 {
		t.Fatalf("already revoked SSO session: %d", code)
	}
}

func TestAdminPasswordResetEndsThatUsersSessions(t *testing.T) {
	e := newSessEnv(t, 0)
	e.seedPW(t, "sess-pw-user", "pw-1", true)
	h, err := auth.HashPassword("admin-pass-1")
	if err != nil {
		t.Fatal(err)
	}
	e.seed(t, "sess-pw-admin", h, true, "admin", true)
	user := e.signIn(t, "sess-pw-user", "pw-1")
	admin, adminOther := e.signIn(t, "sess-pw-admin", "admin-pass-1"), e.signIn(t, "sess-pw-admin", "admin-pass-1")
	uid, _ := e.st.ByUsername(context.Background(), "sess-pw-user")
	aid, _ := e.st.ByUsername(context.Background(), "sess-pw-admin")
	put := func(id int32, pw string) int {
		rec, _ := e.do("PUT", "/admin/users/"+strconv.Itoa(int(id))+"/password", "application/json", `{"password":"`+pw+`"}`, withToken(admin.access))
		return rec.Code
	}
	if code := put(uid.ID, "a-new-password-1"); code != 200 {
		t.Fatalf("reset: %d", code)
	}
	if e.status("GET", "/auth/me", withToken(user.access)) != 401 {
		t.Fatal("session survived a password reset")
	}
	if _, code := e.renew(t, user.refresh); code != 401 {
		t.Fatalf("refresh token survived a password reset: %d", code)
	}
	// Changing one's own password keeps the session in use and ends the others.
	if code := put(aid.ID, "another-new-pass-1"); code != 200 {
		t.Fatalf("own reset: %d", code)
	}
	if e.status("GET", "/auth/me", withToken(admin.access)) != 200 || e.status("GET", "/auth/me", withToken(adminOther.access)) != 401 {
		t.Fatal("own password change: wrong sessions ended")
	}
}

func TestSetupTakesDeviceFieldsAsStrings(t *testing.T) {
	// /auth/setup needs an empty instance, which a shared test database is not; the handler shares signIn with
	// /auth/token. What is checked here is that a setup request body may carry the device fields.
	e := newSessEnv(t, 0)
	rec, _ := e.do("POST", "/auth/setup", "application/json",
		`{"username":"x","password":"y","device_label":7}`, nil)
	if rec.Code != 422 || !strings.Contains(rec.Body.String(), `"device_label"`) {
		t.Fatalf("got %d %s", rec.Code, rec.Body.String())
	}
}
