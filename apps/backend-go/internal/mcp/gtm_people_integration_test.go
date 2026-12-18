//go:build integration

package mcp

import (
	"context"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

var recCaps = []string{CapRecordsRead}

func TestPeopleReadsAreWorkspaceScoped(t *testing.T) {
	e := newGTMEnv(t, "member")
	seedContext(t, e, e.ws, "Mine")
	seedContext(t, e, e.other, "Foreign")
	e.exec(t, e.ws, `INSERT INTO record_observations (workspace_id, record_type, record_id, field_name, value, source, accepted)
		VALUES ($1::text,'person',$1::text||'-p1','title','"VP RevOps"','import',true),
		       ($1::text,'person',$1::text||'-p1','title','"Director"','web',false)`)

	got := e.ok(t, e.ws, recCaps, "search_people", Args{"query": "revops"})
	if got["count"].(float64) != 1 || strings.Contains(mustJSON(t, got), "Foreign") {
		t.Fatalf("search_people: %v", got)
	}
	if got := e.ok(t, e.ws, recCaps, "search_people", Args{"query": "Foreign"}); got["count"].(float64) != 0 {
		t.Fatalf("cross-workspace search: %v", got)
	}

	p := e.ok(t, e.ws, recCaps, "get_person", Args{"person_id": e.ws + "-p1"})
	if p["fields"].(map[string]any)["title"] != "VP RevOps" {
		t.Fatalf("get_person: %v", p)
	}
	if _, m := e.call(t, e.ws, recCaps, "get_person", Args{"person_id": e.other + "-p1"}); m["error"] != "Person not found" {
		t.Fatalf("foreign person: %v", m)
	}

	h := e.ok(t, e.ws, recCaps, "get_record_history", Args{"record_type": "person", "record_id": e.ws + "-p1"})
	obs := h["observations"].([]any)
	if len(obs) != 2 || obs[0].(map[string]any)["source"] != "web" || obs[0].(map[string]any)["accepted"] != false {
		t.Fatalf("history: %v", h)
	}
	if _, m := e.call(t, e.ws, recCaps, "get_record_history", Args{"record_type": "person", "record_id": e.other + "-p1"}); m["error"] != "Record not found" {
		t.Fatalf("foreign history: %v", m)
	}
	if _, m := e.call(t, e.ws, recCaps, "get_record_history", Args{"record_type": "lead", "record_id": "x"}); m["error"] == nil {
		t.Fatalf("bad record_type accepted: %v", m)
	}
}

func TestLeadTimelineIsWorkspaceScoped(t *testing.T) {
	e := newGTMEnv(t, "member")
	e.d.Leads = PGLeadPort{}
	e.s = NewServer(e.d, BuildRegistry(e.d))
	var mine, foreign int64
	for ws, id := range map[string]*int64{e.ws: &mine, e.other: &foreign} {
		e.in(t, ws, func(tx pgx.Tx) error {
			return tx.QueryRow(context.Background(), `INSERT INTO leads (workspace_id, company, status) VALUES ($1,'Acme','new') RETURNING id`, ws).Scan(id)
		})
		e.exec(t, ws, `INSERT INTO signals (id, workspace_id, lead_id, company, signal_type, title, created_at)
			VALUES ($1||'-tl',$1,(SELECT max(id) FROM leads WHERE workspace_id=$1),'Acme','funding','Raised a Series B',extract(epoch from now()))`)
	}
	got := e.ok(t, e.ws, recCaps, "get_lead_timeline", Args{"lead_id": mine})
	if got["lead_id"].(float64) != float64(mine) || !strings.Contains(mustJSON(t, got), "Raised a Series B") {
		t.Fatalf("timeline: %v", got)
	}
	if _, m := e.call(t, e.ws, recCaps, "get_lead_timeline", Args{"lead_id": foreign}); m["error"] != "Lead not found" {
		t.Fatalf("foreign lead: %v", m)
	}
}
