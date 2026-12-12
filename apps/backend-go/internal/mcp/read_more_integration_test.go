//go:build integration

package mcp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

// readMoreEnv is a workspace with two workbooks and three companies, plus a
// second workspace holding rows that must never leak.
type readMoreEnv struct {
	*authEnv
	ws, other string
	raw       string
}

func newReadMoreEnv(t *testing.T) *readMoreEnv {
	t.Helper()
	a := newAuthEnv(t)
	e := &readMoreEnv{authEnv: a}
	uid := a.user(t, "rm")
	e.ws = a.workspace(t, "rm-a", &uid, "")
	e.other = a.workspace(t, "rm-b", &uid, "")
	a.member(t, e.ws, uid, "member")
	e.raw = "ycp_rm_" + a.sfx
	a.token(t, "rmtok", e.raw, e.ws, uid, []string{CapRecordsRead}, nil, nil)
	seed := func(ws string, stmts ...string) {
		if err := a.d.RunInWorkspace(context.Background(), ws, func(tx pgx.Tx) error {
			for _, s := range stmts {
				if _, err := tx.Exec(context.Background(), s, ws); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	seed(e.ws,
		`INSERT INTO workbooks (id, name, workspace_id, status, total_rows, completed_rows, columns_config)
		   VALUES ($1||'-wb1','Alpha',$1,'running',200,50,
		   '[{"id":"email","type":"enrichment","target_field":"email","provider":"hunter"},{"id":"name","type":"text"}]'::jsonb)`,
		`INSERT INTO workbooks (id, name, workspace_id, status, total_rows, completed_rows, columns_config)
		   VALUES ($1||'-wb2','Beta',$1,'draft',0,0,'[]'::jsonb)`,
		`INSERT INTO company_entities (id, workspace_id, canonical_name, accepted_fields)
		   VALUES ($1||'-c1',$1,'Acme Robotics','{"name":"Acme Robotics","domain":"acme.test"}'::jsonb),
		          ($1||'-c2',$1,'Globex','{"name":"Globex","domain":"globex.test"}'::jsonb),
		          ($1||'-c3',$1,'Acme Foods','{"name":"Acme Foods"}'::jsonb)`,
	)
	seed(e.other,
		`INSERT INTO workbooks (id, name, workspace_id, status) VALUES ($1||'-wb','Foreign',$1,'running')`,
		`INSERT INTO company_entities (id, workspace_id, canonical_name, accepted_fields)
		   VALUES ($1||'-c1',$1,'Acme Foreign','{"name":"Acme Foreign"}'::jsonb)`,
	)
	t.Cleanup(func() {
		for _, ws := range []string{e.ws, e.other} {
			_ = a.d.RunInWorkspace(context.Background(), ws, func(tx pgx.Tx) error {
				for _, q := range []string{`DELETE FROM workbooks`, `DELETE FROM company_entities`} {
					_, _ = tx.Exec(context.Background(), q+` WHERE workspace_id=$1`, ws)
				}
				return nil
			})
		}
	})
	return e
}

func (e *readMoreEnv) ctx() Ctx { return Ctx{WorkspaceID: e.ws, Capabilities: capSet(CapRecordsRead)} }

func (e *readMoreEnv) call(t *testing.T, name string, a Args) map[string]any {
	t.Helper()
	d := e.d
	for _, tl := range extraReadTools(d) {
		if tl.Name != name {
			continue
		}
		text, err := tl.Handler(context.Background(), e.ctx(), a)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		var out map[string]any
		if err := json.Unmarshal([]byte(text), &out); err != nil {
			t.Fatalf("%s: %q: %v", name, text, err)
		}
		return out
	}
	t.Fatalf("no tool %s", name)
	return nil
}

func TestListWorkbooksIsWorkspaceScoped(t *testing.T) {
	e := newReadMoreEnv(t)
	got := e.call(t, "list_workbooks", Args{})
	if got["count"].(float64) != 2 {
		t.Fatalf("%v", got)
	}
	for _, w := range got["workbooks"].([]any) {
		m := w.(map[string]any)
		if m["name"] == "Foreign" || m["id"] == e.other+"-wb" {
			t.Fatalf("cross-workspace leak: %v", m)
		}
	}
	if one := e.call(t, "list_workbooks", Args{"limit": 1}); one["count"].(float64) != 1 {
		t.Fatalf("limit: %v", one)
	}
}

func TestGetRunStatus(t *testing.T) {
	e := newReadMoreEnv(t)
	got := e.call(t, "get_run_status", Args{"workbook_id": e.ws + "-wb1"})
	if got["status"] != "running" || got["running"] != true || got["total_rows"].(float64) != 200 ||
		got["completed_rows"].(float64) != 50 || got["progress_pct"].(float64) != 25 {
		t.Fatalf("%v", got)
	}
	if d := e.call(t, "get_run_status", Args{"workbook_id": e.ws + "-wb2"}); d["progress_pct"].(float64) != 0 || d["running"] != false {
		t.Fatalf("%v", d)
	}
	// Another workspace's workbook is "not found", never readable.
	if x := e.call(t, "get_run_status", Args{"workbook_id": e.other + "-wb"}); x["error"] != "Workbook not found" {
		t.Fatalf("%v", x)
	}
}

func TestEstimateRunCost(t *testing.T) {
	e := newReadMoreEnv(t)
	got := e.call(t, "estimate_run_cost", Args{"workbook_id": e.ws + "-wb1"})
	if got["workbook_id"] != e.ws+"-wb1" {
		t.Fatalf("%v", got)
	}
	for _, k := range []string{"worst_usd", "best_usd", "breakdown", "note"} {
		if _, ok := got[k]; !ok {
			t.Fatalf("missing %s in %v", k, got)
		}
	}
	if x := e.call(t, "estimate_run_cost", Args{"workbook_id": e.other + "-wb"}); x["error"] != "Workbook not found" {
		t.Fatalf("%v", x)
	}
	// A workbook with no enrichment columns estimates to zero, not an error.
	if z := e.call(t, "estimate_run_cost", Args{"workbook_id": e.ws + "-wb2"}); z["error"] != nil {
		t.Fatalf("%v", z)
	}
}

func TestSearchCompaniesIsWorkspaceScoped(t *testing.T) {
	e := newReadMoreEnv(t)
	got := e.call(t, "search_companies", Args{"query": "acme"})
	if got["total"].(float64) != 2 || got["count"].(float64) != 2 {
		t.Fatalf("%v", got)
	}
	for _, c := range got["companies"].([]any) {
		if strings.Contains(c.(map[string]any)["id"].(string), e.other) {
			t.Fatalf("cross-workspace leak: %v", c)
		}
	}
	if all := e.call(t, "search_companies", Args{}); all["total"].(float64) != 3 {
		t.Fatalf("%v", all)
	}
	if page := e.call(t, "search_companies", Args{"limit": 1, "offset": 1}); page["count"].(float64) != 1 || page["total"].(float64) != 3 {
		t.Fatalf("%v", page)
	}
	// % and _ are literals, not wildcards.
	if w := e.call(t, "search_companies", Args{"query": "%"}); w["total"].(float64) != 0 {
		t.Fatalf("%v", w)
	}
}

// TestStreamableHTTPEndToEnd drives the Streamable HTTP handler with a real
// token row: initialize, session, tools/list (capability filtered) and a tool call.
func TestStreamableHTTPEndToEnd(t *testing.T) {
	e := newReadMoreEnv(t)
	d := e.d
	d.Cfg = Config{RequireAuth: true}
	t.Setenv("OPENGTM_MCP_SSE_ALLOW_NONLOOPBACK", "")
	h := StreamableHTTPHandler(NewServer(d, BuildRegistry(d)), d)
	do := func(auth, sid, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "http://127.0.0.1:3101/mcp", strings.NewReader(body))
		r.Header.Set("Accept", "application/json, text/event-stream")
		if auth != "" {
			r.Header.Set("Authorization", auth)
		}
		if sid != "" {
			r.Header.Set("Mcp-Session-Id", sid)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	if w := do("", "", initBody); w.Code != http.StatusUnauthorized {
		t.Fatalf("no token: %d", w.Code)
	}
	if w := do("Bearer ycp_wrong", "", initBody); w.Code != http.StatusUnauthorized {
		t.Fatalf("bad token: %d", w.Code)
	}
	auth := "Bearer " + e.raw
	w := do(auth, "", initBody)
	sid := w.Header().Get("Mcp-Session-Id")
	if w.Code != 200 || sid == "" || !strings.Contains(w.Body.String(), "2025-03-26") {
		t.Fatalf("initialize: %d %v %s", w.Code, w.Header(), w.Body.String())
	}
	if w = do(auth, sid, `{"jsonrpc":"2.0","method":"notifications/initialized"}`); w.Code != 202 {
		t.Fatalf("initialized: %d", w.Code)
	}
	w = do(auth, sid, `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`)
	var list struct {
		Result struct {
			Tools []struct{ Name string } `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, tl := range list.Result.Tools {
		seen[tl.Name] = true
	}
	for _, n := range append([]string{"get_company"}, extraReadNames...) {
		if !seen[n] {
			t.Fatalf("records:read token does not list %s: %s", n, w.Body.String())
		}
	}
	if seen["find_leads"] || seen["create_workbook"] {
		t.Fatalf("token lists tools it lacks the capability for: %s", w.Body.String())
	}
	w = do(auth, sid, `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_workbooks","arguments":{}}}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `Alpha`) || strings.Contains(w.Body.String(), "Foreign") {
		t.Fatalf("call: %d %s", w.Code, w.Body.String())
	}
	// A tool the token lacks the capability for is refused at call time too.
	w = do(auth, sid, `{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"find_leads","arguments":{"query":"x"}}}`)
	if !strings.Contains(w.Body.String(), `"isError": true`) {
		t.Fatalf("capability bypass: %s", w.Body.String())
	}
}
