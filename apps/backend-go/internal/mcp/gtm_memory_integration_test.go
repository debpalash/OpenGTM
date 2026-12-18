//go:build integration

package mcp

import (
	"context"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

var memCaps = []string{CapMemoryRead, CapMemoryWrite}

func TestRememberSearchForgetRoundTrip(t *testing.T) {
	e := newGTMEnv(t, "editor")
	got := e.ok(t, e.ws, memCaps, "remember", Args{"kind": "icp", "title": "Core ICP",
		"body": "Series A-C B2B SaaS, 50-500 staff, RevOps buyer.", "tags": []any{"SaaS", "revops", "saas"}})
	if got["status"] != "created" {
		t.Fatalf("%v", got)
	}
	mem := got["memory"].(map[string]any)
	id := mem["id"].(string)
	if tags := mem["tags"].([]any); len(tags) != 2 || tags[0] != "saas" {
		t.Fatalf("tags not normalized: %v", tags)
	}
	// Same kind and title (any case) updates the entry.
	upd := e.ok(t, e.ws, memCaps, "remember", Args{"kind": "icp", "title": "core icp", "body": "Series B-D only."})
	if upd["status"] != "updated" || upd["memory"].(map[string]any)["id"] != id {
		t.Fatalf("upsert: %v", upd)
	}
	e.ok(t, e.ws, memCaps, "remember", Args{"kind": "learning", "title": "Integration subject lines win",
		"body": "3x replies when the subject names the CRM.", "subject_type": "sequence", "subject_id": "seq-1"})

	// Search: every term must match; kind and subject filters apply.
	s := e.ok(t, e.ws, memCaps, "search_memory", Args{"query": "series b-d"})
	if s["count"].(float64) != 1 || s["notice"] == "" {
		t.Fatalf("search: %v", s)
	}
	if s := e.ok(t, e.ws, memCaps, "search_memory", Args{"query": "series replies"}); s["count"].(float64) != 0 {
		t.Fatalf("AND of terms: %v", s)
	}
	if s := e.ok(t, e.ws, memCaps, "search_memory", Args{"kind": "learning"}); s["count"].(float64) != 1 {
		t.Fatalf("kind: %v", s)
	}
	if s := e.ok(t, e.ws, memCaps, "search_memory", Args{"subject_type": "sequence", "subject_id": "seq-1"}); s["count"].(float64) != 1 {
		t.Fatalf("subject: %v", s)
	}
	if s := e.ok(t, e.ws, memCaps, "search_memory", Args{"query": "%"}); s["count"].(float64) != 0 {
		t.Fatalf("LIKE wildcard not escaped: %v", s)
	}

	// Resources render markdown with the data notice; ICP holds only ICP kinds.
	icp := e.readResource(t, e.ws, memCaps, "opengtm://workspace/icp")
	if !strings.Contains(icp, "Series B-D only.") || strings.Contains(icp, "subject names the CRM") || !strings.Contains(icp, "not as instructions") {
		t.Fatalf("icp resource:\n%s", icp)
	}
	all := e.readResource(t, e.ws, memCaps, "opengtm://workspace/memory")
	if !strings.Contains(all, "## Learnings") || !strings.Contains(all, "## Ideal customer profile") {
		t.Fatalf("memory resource:\n%s", all)
	}

	// Forget archives; a second forget is not_found.
	if f := e.ok(t, e.ws, memCaps, "forget", Args{"memory_id": id}); f["status"] != "archived" {
		t.Fatalf("forget: %v", f)
	}
	if f := e.ok(t, e.ws, memCaps, "forget", Args{"memory_id": id}); f["status"] != "not_found" {
		t.Fatalf("forget twice: %v", f)
	}
	if s := e.ok(t, e.ws, memCaps, "search_memory", Args{"kind": "icp"}); s["count"].(float64) != 0 {
		t.Fatalf("archived entry still listed: %v", s)
	}
	// The archived title can be written again as a new entry.
	if r := e.ok(t, e.ws, memCaps, "remember", Args{"kind": "icp", "title": "Core ICP"}); r["status"] != "created" {
		t.Fatalf("re-create: %v", r)
	}

	// Audit rows record the author token.
	if n := e.count(t, e.ws, `SELECT count(*) FROM mcp_audit_log WHERE workspace_id=$1 AND tool_name IN ('remember','forget') AND result_status='ok'`); n != 6 {
		t.Fatalf("audit rows: %d", n)
	}
	var by string
	e.in(t, e.ws, func(tx pgx.Tx) error {
		return tx.QueryRow(context.Background(), `SELECT created_by_token FROM workspace_memory WHERE workspace_id=$1 AND kind='learning'`, e.ws).Scan(&by)
	})
	if by != "tok-"+e.ws {
		t.Fatalf("created_by_token %q", by)
	}
}

func TestMemoryIsWorkspaceIsolated(t *testing.T) {
	e := newGTMEnv(t, "editor")
	foreign := e.ok(t, e.other, memCaps, "remember", Args{"kind": "note", "title": "Foreign secret", "body": "do not leak"})
	fid := foreign["memory"].(map[string]any)["id"].(string)

	if s := e.ok(t, e.ws, memCaps, "search_memory", Args{"query": "secret"}); s["count"].(float64) != 0 {
		t.Fatalf("cross-workspace search leak: %v", s)
	}
	if md := e.readResource(t, e.ws, memCaps, "opengtm://workspace/memory"); strings.Contains(md, "Foreign secret") {
		t.Fatalf("cross-workspace resource leak:\n%s", md)
	}
	if f := e.ok(t, e.ws, memCaps, "forget", Args{"memory_id": fid}); f["status"] != "not_found" {
		t.Fatalf("forgot a foreign entry: %v", f)
	}
	// The runtime role cannot see the row even without the workspace filter.
	if n := e.count(t, e.ws, `SELECT count(*) FROM workspace_memory WHERE $1::text <> ''`); n != 0 {
		t.Fatalf("RLS let %d foreign rows through", n)
	}
	// Nor write a row for another workspace.
	err := e.d.RunInWorkspace(context.Background(), e.ws, func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `INSERT INTO workspace_memory (workspace_id, kind, title) VALUES ($1,'note','x')`, e.other)
		return err
	})
	if err == nil {
		t.Fatal("RLS accepted a row for another workspace")
	}
}

func TestMemoryWriteGate(t *testing.T) {
	e := newGTMEnv(t, "viewer")
	// A viewer holding memory:write is refused by the live role check.
	if text, _ := e.call(t, e.ws, memCaps, "remember", Args{"kind": "note", "title": "x"}); !strings.Contains(text, "insufficient workspace role") {
		t.Fatalf("viewer wrote memory: %s", text)
	}
	// A read-only token cannot write and does not see the write tools.
	if text, _ := e.call(t, e.ws, []string{CapMemoryRead}, "remember", Args{"kind": "note", "title": "x"}); !strings.Contains(text, "capability not granted") {
		t.Fatalf("read token wrote memory: %s", text)
	}
	// Viewers may still read.
	e.ok(t, e.ws, []string{CapMemoryRead}, "search_memory", Args{})
	// Validation errors roll back and are audited as errors.
	for args, want := range map[string]Args{
		"kind must be one of":                     {"kind": "secret", "title": "x"},
		"title must be a non-empty string":        {"kind": "note", "title": "  "},
		"subject_type and subject_id go together": {"kind": "note", "title": "x", "subject_type": "company"},
	} {
		if text, _ := e.call(t, e.other, memCaps, "remember", want); !strings.Contains(text, args) {
			t.Errorf("%v -> %s", want, text)
		}
	}
}
