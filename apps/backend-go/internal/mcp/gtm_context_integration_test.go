//go:build integration

package mcp

import (
	"strings"
	"testing"
)

func seedContext(t *testing.T, e *gtmEnv, ws, tag string) {
	t.Helper()
	e.exec(t, ws,
		`INSERT INTO company_entities (id, workspace_id, canonical_name, accepted_fields)
		   VALUES ($1||'-c1',$1,'`+tag+` Robotics','{"name":"`+tag+` Robotics","domain":"r.test","industry":"robots"}'::jsonb),
		          ($1||'-c2',$1,'`+tag+` Foods','{"name":"`+tag+` Foods"}'::jsonb)`,
		`INSERT INTO person_entities (id, workspace_id, full_name, accepted_fields)
		   VALUES ($1||'-p1',$1,'`+tag+` Person','{"full_name":"`+tag+` Person","email":"p@r.test","title":"VP RevOps"}'::jsonb)`,
		`INSERT INTO workbooks (id, name, workspace_id, status, total_rows, completed_rows)
		   VALUES ($1||'-wb','`+tag+` list',$1,'completed',10,10)`,
		`INSERT INTO outreach_sequences (id, workspace_id, name, steps, status, consent_basis)
		   VALUES (substr(md5($1),1,30)||'-s1',$1,'`+tag+` sequence','[{"step_number":1},{"step_number":2}]','draft','')`,
		`INSERT INTO signals (id, workspace_id, company, signal_type, title, read) VALUES ($1||'-sig',$1,'`+tag+` Robotics','hiring','Hiring SDRs',false)`,
	)
}

func TestWorkspaceContextSectionsFollowCapabilities(t *testing.T) {
	e := newGTMEnv(t, "editor")
	seedContext(t, e, e.ws, "Mine")
	seedContext(t, e, e.other, "Foreign")
	e.ok(t, e.ws, memCaps, "remember", Args{"kind": "icp", "title": "ICP", "body": "Robotics makers"})
	e.ok(t, e.ws, memCaps, "remember", Args{"kind": "learning", "title": "not in context"})

	// records:read alone: no sequences, no memory.
	text, m := e.call(t, e.ws, []string{CapRecordsRead}, "get_workspace_context", Args{})
	if m == nil || m["error"] != nil {
		t.Fatalf("%s", text)
	}
	counts := m["counts"].(map[string]any)
	if counts["companies"].(float64) != 2 || counts["people"].(float64) != 1 || counts["people_with_email"].(float64) != 1 ||
		counts["workbooks"].(float64) != 1 || counts["unread_signals"].(float64) != 1 {
		t.Fatalf("counts %v", counts)
	}
	if m["sequences"] != nil || m["memory"] != nil {
		t.Fatalf("sections without capability: %s", text)
	}
	if strings.Contains(text, "Foreign") {
		t.Fatalf("cross-workspace leak: %s", text)
	}
	cf := m["fields"].(map[string]any)["company"].([]any)
	if cf[0].(map[string]any)["field"] != "name" || cf[0].(map[string]any)["records"].(float64) != 2 {
		t.Fatalf("company fields %v", cf)
	}
	if !strings.Contains(text, "a person reviews and starts the sequence") {
		t.Fatalf("rules missing: %s", text)
	}

	// With outreach:read and memory:read the sections appear.
	all := []string{CapRecordsRead, CapOutreachRead, CapMemoryRead}
	_, m = e.call(t, e.ws, all, "get_workspace_context", Args{})
	seqs := m["sequences"].([]any)
	if len(seqs) != 1 || seqs[0].(map[string]any)["steps"].(float64) != 2 || seqs[0].(map[string]any)["consent_basis_set"] != false {
		t.Fatalf("sequences %v", seqs)
	}
	mem := m["memory"].([]any)
	if len(mem) != 1 || mem[0].(map[string]any)["title"] != "ICP" {
		t.Fatalf("memory %v", mem)
	}

	// The resource carries the same payload.
	if r := e.readResource(t, e.ws, all, "opengtm://workspace/context"); !strings.Contains(r, `"Robotics makers"`) || strings.Contains(r, "Foreign") {
		t.Fatalf("resource %s", r)
	}
}
