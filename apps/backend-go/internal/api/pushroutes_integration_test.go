//go:build integration

package api

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/audit"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/contract"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/identity"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/push"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/tenancy"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/testpg"
)

type recordingProvider struct {
	mu   sync.Mutex
	sent []push.Message
}

func (p *recordingProvider) Send(_ context.Context, m push.Message) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.sent = append(p.sent, m)
	return nil
}

type pushEnv struct {
	mcpEnv
	notifier *push.Notifier
	android  *recordingProvider
}

// newPushEnv serves the push routes as the non-superuser application role. platforms are the configured
// providers; none is a server without push credentials.
func newPushEnv(t *testing.T, platforms ...string) pushEnv {
	t.Helper()
	return pushEnvOn(t, testpg.NewAppPool(t, 4), platforms...)
}

// pushEnvOn is newPushEnv on an existing pool: a test that compares differently configured servers uses one
// database session lock for all of them.
func pushEnvOn(t *testing.T, pool *pgxpool.Pool, platforms ...string) pushEnv {
	t.Helper()
	st := identity.NewStore(pool)
	e := pushEnv{android: &recordingProvider{}}
	providers := map[string]push.Provider{}
	for _, p := range platforms {
		if p == push.PlatformAndroid {
			providers[p] = e.android
		} else {
			providers[p] = &recordingProvider{}
		}
	}
	e.notifier = push.New(pool, providers, nil)
	t.Cleanup(func() { e.notifier.Close(context.Background()) })
	r := httpx.NewRouter()
	r.Use(httpx.RequestID(), audit.Middleware(pool, nil))
	RegisterPush(r, Deps{Pool: pool, Signer: testSigner, Identity: st, Push: e.notifier})
	e.mcpEnv = mcpEnv{env: env{h: r.Handler(), st: st}, pool: pool}
	return e
}

// space creates a workspace owned by a new admin and returns the admin's id and headers.
func (e pushEnv) space(t *testing.T, ws, name string) (int32, map[string]string) {
	t.Helper()
	uid, hdr := e.admin(t, ws, name)
	t.Cleanup(func() { e.wipe(ws) })
	return uid, hdr
}

func (e pushEnv) wipe(ws string) {
	c := context.Background()
	_ = tenancy.InWorkspace(c, e.pool, ws, func(tx pgx.Tx) error {
		_, err := tx.Exec(c, `DELETE FROM push_devices WHERE workspace_id = $1`, ws)
		return err
	})
}

type deviceRow struct {
	UserID      int32
	Platform    string
	Token       string
	Origin      string
	Events      []string
	ShowDetails bool
}

func devicesIn(t *testing.T, pool *pgxpool.Pool, ws string) []deviceRow {
	t.Helper()
	ctx := context.Background()
	out := []deviceRow{}
	if err := tenancy.InWorkspace(ctx, pool, ws, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT user_id, platform, token, origin, events, show_details FROM push_devices ORDER BY token`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var d deviceRow
			if err := rows.Scan(&d.UserID, &d.Platform, &d.Token, &d.Origin, &d.Events, &d.ShowDetails); err != nil {
				return err
			}
			out = append(out, d)
		}
		return rows.Err()
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

// pushFixture checks one exchange against testdata/contract/push/<name>.json. These routes exist only in Go,
// so the fixtures are written by this test rather than recorded from FastAPI: run the integration tests of
// this package with UPDATE_PUSH_FIXTURES=1 to rewrite them, and review the diff as a contract change.
func pushFixture(t *testing.T, e pushEnv, name, method, path, body string, hdr map[string]string) contract.Resp {
	t.Helper()
	_, got := e.do(method, path, "application/json", body, hdr)
	if os.Getenv("UPDATE_PUSH_FIXTURES") == "1" {
		writePushFixture(t, name, method, path, body, hdr, got)
		return got
	}
	fx := contract.Load(t, "push/"+name)
	if fx.Request.Method != method || fx.Request.Path != path {
		t.Fatalf("%s: fixture is for %s %s", name, fx.Request.Method, fx.Request.Path)
	}
	if body != "" && !jsonSame(fx.Request.Body, []byte(body)) {
		t.Fatalf("%s: fixture request body differs from the test's", name)
	}
	contract.AssertEqual(t, got, fx.Response, contract.IgnoreShapeOf("$.id"))
	return got
}

func jsonSame(a, b []byte) bool {
	var x, y any
	return json.Unmarshal(a, &x) == nil && json.Unmarshal(b, &y) == nil && reflect.DeepEqual(x, y)
}

func writePushFixture(t *testing.T, name, method, path, body string, hdr map[string]string, got contract.Resp) {
	t.Helper()
	req := contract.Req{Method: method, Path: path, Headers: map[string]string{}}
	for k := range hdr {
		req.Headers[k] = "<redacted>"
	}
	if body != "" {
		req.Body = json.RawMessage(body)
	}
	var b map[string]any
	if json.Unmarshal(got.Body, &b) == nil {
		if _, ok := b["id"]; ok {
			b["id"] = "00000000-0000-4000-8000-000000000000"
			got.Body, _ = json.Marshal(b)
		}
	}
	lower := map[string]string{}
	for k, v := range got.Headers {
		lower[strings.ToLower(k)] = v
	}
	got.Headers = lower
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(contract.Fixture{Request: req, Response: got}); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join("..", "..", "testdata", "contract", "push")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name+".json"), out.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

const pushDevice = `{"platform":"android","token":"fcm-token-1","origin":"https://gtm.example.org","events":["run.completed","run.failed"],"show_details":false}`

func TestPushConfigReportsWhatTheServerCanNotify(t *testing.T) {
	on := newPushEnv(t, push.PlatformAndroid, push.PlatformIOS)
	_, hdr := on.space(t, "push-rt-cfg", "push-rt-cfg-adm")
	pushFixture(t, on, "config_enabled", "GET", "/api/push/config", "", hdr)

	half := pushEnvOn(t, on.pool, push.PlatformIOS)
	rec, _ := half.do("GET", "/api/push/config", "", "", hdr)
	if rec.Code != 200 || !jsonSame(rec.Body.Bytes(), []byte(`{"enabled":true,"platforms":["ios"],"events":["run.completed","run.failed","draft.review"]}`)) {
		t.Fatalf("ios only: %d %s", rec.Code, rec.Body)
	}

	off := pushEnvOn(t, on.pool)
	if off.notifier != nil {
		t.Fatal("a notifier without providers")
	}
	pushFixture(t, off, "config_disabled", "GET", "/api/push/config", "", hdr)
	// A server without credentials refuses registration, and unregistering still works.
	pushFixture(t, off, "register_not_configured", "PUT", "/api/push/devices", pushDevice, hdr)
	if n := len(devicesIn(t, off.pool, "push-rt-cfg")); n != 0 {
		t.Fatalf("%d devices stored on a server without push", n)
	}
	rec, _ = off.do("POST", "/api/push/devices/unregister", "application/json", `{"token":"fcm-token-1"}`, bearer("push-rt-cfg-adm"))
	if rec.Code != 200 {
		t.Fatalf("unregister on a server without push: %d %s", rec.Code, rec.Body)
	}

	// Registering an iPhone on a server that only has Firebase credentials is the same refusal.
	androidOnly := pushEnvOn(t, on.pool, push.PlatformAndroid)
	rec, _ = androidOnly.do("PUT", "/api/push/devices", "application/json",
		`{"platform":"ios","token":"apns-1","origin":"https://gtm.example.org","events":[]}`, hdr)
	if rec.Code != 409 {
		t.Fatalf("ios device on an android-only server: %d %s", rec.Code, rec.Body)
	}
}

func TestPushRoutesNeedASignedInMember(t *testing.T) {
	e := newPushEnv(t, push.PlatformAndroid)
	e.space(t, "push-rt-auth", "push-rt-auth-adm")
	pushFixture(t, e, "register_unauthenticated", "PUT", "/api/push/devices", pushDevice, nil)
	for _, c := range [][2]string{{"GET", "/api/push/config"}, {"POST", "/api/push/devices/unregister"}} {
		if rec, _ := e.do(c[0], c[1], "application/json", `{"token":"x"}`, nil); rec.Code != 401 {
			t.Errorf("%s %s unauthenticated: %d", c[0], c[1], rec.Code)
		}
	}
	// A signed-in user who is not a member of the named workspace cannot register a device in it.
	e.seed(t, "push-rt-outsider", pythonHash, true, "user", false)
	outsider := bearer("push-rt-outsider")
	outsider["X-Workspace-Id"] = "push-rt-auth"
	if rec, _ := e.do("PUT", "/api/push/devices", "application/json", pushDevice, outsider); rec.Code != 403 {
		t.Fatalf("non-member registration: %d %s", rec.Code, rec.Body)
	}
	if n := len(devicesIn(t, e.pool, "push-rt-auth")); n != 0 {
		t.Fatalf("%d devices stored", n)
	}
}

func TestRegisterStoresTheDeviceForTheCallerAndWorkspace(t *testing.T) {
	e := newPushEnv(t, push.PlatformAndroid, push.PlatformIOS)
	ann, annHdr := e.space(t, "push-rt-a", "push-rt-ann")
	got := pushFixture(t, e, "register_ok", "PUT", "/api/push/devices", pushDevice, annHdr)
	var out struct{ ID string }
	if json.Unmarshal(got.Body, &out) != nil || len(out.ID) != 36 {
		t.Fatalf("id: %s", got.Body)
	}
	want := []deviceRow{{ann, "android", "fcm-token-1", "https://gtm.example.org", []string{"run.completed", "run.failed"}, false}}
	if rows := devicesIn(t, e.pool, "push-rt-a"); !reflect.DeepEqual(rows, want) {
		t.Fatalf("stored: %+v", rows)
	}

	// Registering again changes the preferences in place.
	rec, _ := e.do("PUT", "/api/push/devices", "application/json",
		`{"platform":"android","token":"fcm-token-1","origin":"https://gtm.example.org","events":["draft.review"],"show_details":true}`, annHdr)
	var again struct{ ID string }
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &again) != nil || again.ID != out.ID {
		t.Fatalf("re-register: %d %s", rec.Code, rec.Body)
	}
	want[0].Events, want[0].ShowDetails = []string{"draft.review"}, true
	if rows := devicesIn(t, e.pool, "push-rt-a"); !reflect.DeepEqual(rows, want) {
		t.Fatalf("after update: %+v", rows)
	}

	// The same phone signed in to another account of the workspace now notifies that account only.
	e.seed(t, "push-rt-bob", pythonHash, true, "user", false)
	bob := e.mustUserByName(t, "push-rt-bob").ID
	e.member(t, "push-rt-a", bob, "member")
	bobHdr := bearer("push-rt-bob")
	bobHdr["X-Workspace-Id"] = "push-rt-a"
	if rec, _ := e.do("PUT", "/api/push/devices", "application/json", pushDevice, bobHdr); rec.Code != 200 {
		t.Fatalf("hand-over: %d %s", rec.Code, rec.Body)
	}
	rows := devicesIn(t, e.pool, "push-rt-a")
	if len(rows) != 1 || rows[0].UserID != bob {
		t.Fatalf("after hand-over: %+v", rows)
	}

	// The registration is what the notifier sends to.
	if sent, err := e.notifier.Deliver(context.Background(), "push-rt-a", push.Event{Kind: push.EventRunCompleted, Path: "/agents/j1"}); err != nil || sent != 1 {
		t.Fatalf("deliver: %d %v", sent, err)
	}
	m := e.android.sent[0]
	if m.Token != "fcm-token-1" || m.Body != "A run finished." || m.Data["server"] != "https://gtm.example.org" || m.Data["workspace"] != "push-rt-a" {
		t.Fatalf("message: %+v", m)
	}
}

func TestRegisterValidation(t *testing.T) {
	e := newPushEnv(t, push.PlatformAndroid)
	_, hdr := e.space(t, "push-rt-v", "push-rt-v-adm")
	pushFixture(t, e, "register_invalid", "PUT", "/api/push/devices",
		`{"platform":"windows","token":"","origin":"https://gtm.example.org/agents","events":["lead.created"]}`, hdr)
	if n := len(devicesIn(t, e.pool, "push-rt-v")); n != 0 {
		t.Fatalf("%d devices stored from an invalid body", n)
	}
}

func TestUnregisterForgetsTheTokenInEveryWorkspaceOfTheCaller(t *testing.T) {
	e := newPushEnv(t, push.PlatformAndroid)
	ann, annA := e.space(t, "push-rt-u1", "push-rt-u-ann")
	e.workspace(t, "push-rt-u2", ann)
	t.Cleanup(func() { e.wipe("push-rt-u2") })
	e.member(t, "push-rt-u2", ann, "admin")
	annB := bearer("push-rt-u-ann")
	annB["X-Workspace-Id"] = "push-rt-u2"
	// Bob shares workspace u2 and has his own phone, plus (after a hand-over elsewhere) the same token value
	// in a workspace Ann cannot reach.
	bob, bobC := e.space(t, "push-rt-u3", "push-rt-u-bob")
	e.member(t, "push-rt-u2", bob, "member")
	bobB := bearer("push-rt-u-bob")
	bobB["X-Workspace-Id"] = "push-rt-u2"

	put := func(hdr map[string]string, token string) {
		t.Helper()
		body := `{"platform":"android","token":"` + token + `","origin":"https://gtm.example.org","events":["run.failed"]}`
		if rec, _ := e.do("PUT", "/api/push/devices", "application/json", body, hdr); rec.Code != 200 {
			t.Fatalf("register %s: %d %s", token, rec.Code, rec.Body)
		}
	}
	put(annA, "ann-phone")
	put(annB, "ann-phone")
	put(annB, "ann-tablet")
	put(bobB, "bob-phone")
	put(bobC, "ann-phone") // same value, Bob's row in Bob's workspace

	// Sign-out sends no workspace header.
	got := pushFixture(t, e, "unregister_ok", "POST", "/api/push/devices/unregister", `{"token":"ann-phone"}`, bearer("push-rt-u-ann"))
	if !jsonSame(got.Body, []byte(`{"ok":true,"removed":2}`)) {
		t.Fatalf("unregister: %s", got.Body)
	}
	tokens := func(ws string) []string {
		out := []string{}
		for _, d := range devicesIn(t, e.pool, ws) {
			out = append(out, d.Token)
		}
		return out
	}
	if got := tokens("push-rt-u1"); len(got) != 0 {
		t.Fatalf("u1 still has %v", got)
	}
	if got := tokens("push-rt-u2"); !reflect.DeepEqual(got, []string{"ann-tablet", "bob-phone"}) {
		t.Fatalf("u2 has %v", got)
	}
	if got := tokens("push-rt-u3"); !reflect.DeepEqual(got, []string{"ann-phone"}) {
		t.Fatalf("another account's registration was removed: %v", got)
	}

	// Again: nothing left to remove, same answer shape.
	rec, _ := e.do("POST", "/api/push/devices/unregister", "application/json", `{"token":"ann-phone"}`, bearer("push-rt-u-ann"))
	if rec.Code != 200 || !jsonSame(rec.Body.Bytes(), []byte(`{"ok":true,"removed":0}`)) {
		t.Fatalf("second unregister: %d %s", rec.Code, rec.Body)
	}
	// Bob cannot remove Ann's tablet by naming its token.
	rec, _ = e.do("POST", "/api/push/devices/unregister", "application/json", `{"token":"ann-tablet"}`, bearer("push-rt-u-bob"))
	if rec.Code != 200 || !jsonSame(rec.Body.Bytes(), []byte(`{"ok":true,"removed":0}`)) || len(tokens("push-rt-u2")) != 2 {
		t.Fatalf("unregister of another account's token: %d %s", rec.Code, rec.Body)
	}
	if rec, _ := e.do("POST", "/api/push/devices/unregister", "application/json", `{}`, bearer("push-rt-u-ann")); rec.Code != 422 {
		t.Fatalf("unregister without a token: %d", rec.Code)
	}
}
