//go:build integration

package mcp

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/jackc/pgx/v5"
)

// gtmEnv is two workspaces (ws, where the caller is a member with role, and
// other, which must never leak) and a Server over the full production registry
// with writes enabled. Calls go through the real execute/write pipeline.
type gtmEnv struct {
	*authEnv
	ws, other string
	uid       int32
	s         *Server
}

func newGTMEnv(t *testing.T, role string) *gtmEnv {
	t.Helper()
	a := newAuthEnv(t)
	e := &gtmEnv{authEnv: a}
	e.uid = a.user(t, "gtm")
	e.ws = a.workspace(t, "gtm-a", &e.uid, "")
	e.other = a.workspace(t, "gtm-b", &e.uid, "")
	a.member(t, e.ws, e.uid, role)
	a.member(t, e.other, e.uid, "admin")
	d := a.d
	d.Cfg = Config{WriteEnabled: true, MaxWritesPerDay: 1000}
	e.d = d
	e.s = NewServer(d, BuildRegistry(d))
	t.Cleanup(func() {
		c := context.Background()
		for _, ws := range []string{e.ws, e.other} {
			// One transaction per table: a failed delete must not abort the rest.
			for _, q := range []string{`DELETE FROM workspace_memory`, `DELETE FROM mcp_audit_log`,
				`DELETE FROM trigger_cap_reservations`, `DELETE FROM outreach_suppressions`,
				`DELETE FROM outreach_sends`, `DELETE FROM outreach_enrollments`, `DELETE FROM outreach_sequences`,
				`DELETE FROM signals`, `DELETE FROM record_observations`, `DELETE FROM person_employments`,
				`DELETE FROM person_entities`, `DELETE FROM company_entities`, `DELETE FROM workbooks`, `DELETE FROM leads`} {
				_ = e.d.RunInWorkspace(c, ws, func(tx pgx.Tx) error {
					_, err := tx.Exec(c, q+` WHERE workspace_id=$1`, ws)
					return err
				})
			}
		}
	})
	return e
}

// in runs fn in a transaction bound to ws (seeding and assertions).
func (e *gtmEnv) in(t *testing.T, ws string, fn func(tx pgx.Tx) error) {
	t.Helper()
	if err := e.d.RunInWorkspace(context.Background(), ws, fn); err != nil {
		t.Fatal(err)
	}
}

// exec seeds ws with statements whose $1 is the workspace id.
func (e *gtmEnv) exec(t *testing.T, ws string, stmts ...string) {
	t.Helper()
	e.in(t, ws, func(tx pgx.Tx) error {
		for _, s := range stmts {
			if _, err := tx.Exec(context.Background(), s, ws); err != nil {
				return err
			}
		}
		return nil
	})
}

func (e *gtmEnv) ctxFor(ws string, caps ...string) Ctx {
	uid := e.uid
	return Ctx{WorkspaceID: ws, UserID: &uid, TokenID: "tok-" + ws, Capabilities: capSet(caps...)}
}

// call runs one tools/call as a token of ws holding caps; it returns the raw
// text and the decoded object (nil when the text is not an object).
func (e *gtmEnv) call(t *testing.T, ws string, caps []string, name string, a Args) (string, map[string]any) {
	t.Helper()
	text := e.s.callTool(context.Background(), e.ctxFor(ws, caps...), name, a)
	var m map[string]any
	_ = json.Unmarshal([]byte(text), &m)
	return text, m
}

// ok is call that fails the test on an {"error": ...} answer.
func (e *gtmEnv) ok(t *testing.T, ws string, caps []string, name string, a Args) map[string]any {
	t.Helper()
	text, m := e.call(t, ws, caps, name, a)
	if m == nil || m["error"] != nil {
		t.Fatalf("%s(%v): %s", name, a, text)
	}
	return m
}

// rpc sends one JSON-RPC message as a token of ws holding caps.
func (e *gtmEnv) rpc(t *testing.T, ws string, caps []string, body string) map[string]any {
	t.Helper()
	got, ok := e.s.Handle(context.Background(), e.ctxFor(ws, caps...), []byte(body))
	if !ok {
		t.Fatalf("no answer to %s", body)
	}
	var m map[string]any
	if err := json.Unmarshal(got, &m); err != nil {
		t.Fatalf("%s: %v", got, err)
	}
	return m
}

// readResource returns the text of resources/read uri, failing on an error.
func (e *gtmEnv) readResource(t *testing.T, ws string, caps []string, uri string) string {
	t.Helper()
	m := e.rpc(t, ws, caps, `{"jsonrpc":"2.0","id":1,"method":"resources/read","params":{"uri":"`+uri+`"}}`)
	r, _ := m["result"].(map[string]any)
	if r == nil {
		t.Fatalf("resources/read %s: %v", uri, m)
	}
	return r["contents"].([]any)[0].(map[string]any)["text"].(string)
}

func (e *gtmEnv) count(t *testing.T, ws, q string) int {
	t.Helper()
	var n int
	e.in(t, ws, func(tx pgx.Tx) error { return tx.QueryRow(context.Background(), q, ws).Scan(&n) })
	return n
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
