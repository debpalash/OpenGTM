//go:build integration

package workbook_test

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/emailverify"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/providers"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/wbcrud"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/workbook"
)

// With GO_EXECUTOR_FULL_RUN the single-cell route never proxies to the Python API:
// output columns and email verification run in process, and a column whose Python worker
// is unavailable becomes an error cell instead of a proxy to Python.
func TestCellRunFullRunNeverProxies(t *testing.T) {
	e := setup(t, wsA)
	cols := `[{"id":"o","type":"output","name":"O","destination":"sequencer","destination_config":{"sequence_id":"s1"}},
	  {"id":"em","type":"waterfall","name":"Em","target_field":"email","waterfall":["hunter_io"]},
	  {"id":"ai","type":"ai_formula","name":"AI","prompt":"hi {company}"}]`
	ids := e.seed(wsA, "wb-full", cols, 1, 0)
	d := e.deps(newSim(t, nil), nil)
	d.Runner = &fakeRunner{fn: func(context.Context, string, providers.Input) (providers.Output, error) {
		return providers.Output{Confidence: 0.9, Extra: obj("email", "a@acme0.example.com")}, nil
	}}
	rec := &recorder{}
	fp := fakePorts{rec: rec, dest: map[string]json.RawMessage{"sequencer": json.RawMessage(`{}`)}}
	d.Output = &workbook.OutputPorts{Outreach: outreachFake{fp}}
	d.Verify = workbook.VerifyFunc(func(context.Context, string, string) (emailverify.Result, error) {
		return emailverify.Result{Status: "valid", Source: "smtp", Confidence: 0.95}, nil
	})
	req := func(col string) workbook.CellRequest {
		return workbook.CellRequest{WorkspaceID: wsA, WorkbookID: "wb-full", RowID: int64(ids[0]), ColumnID: col}
	}
	// Without the full-run wiring there is no Python API to proxy to (plan 15 cutover): each cell is an error cell
	// naming what is missing, never a proxy.
	for c, code := range map[string]string{"o": "output_column", "em": "email_verification", "ai": "ai_runner_unavailable"} {
		r, err := workbook.EnrichCell(e.ctx, d, req(c))
		if err != nil || r.Status() != "error" || r.Error == nil || *r.Error != code {
			t.Fatalf("%s without the full-run wiring: %+v %v (want error %q)", c, r, err, code)
		}
	}
	d.FullRun = true
	r, err := workbook.EnrichCell(e.ctx, d, req("em"))
	if err != nil || r.Status() != "complete" || r.Value != "a@acme0.example.com" {
		t.Fatalf("email cell: %+v %v %v", r, err, deref(r.Error))
	}
	if got := e.str(wsA, `SELECT enrichments::jsonb #>> '{em,verify_status}' FROM workbook_rows WHERE id = $1`, ids[0]); got != "valid" {
		t.Fatalf("verify_status %q", got)
	}
	// the sequencer needs an email on the row: the cell above wrote "em", not "email"
	r, err = workbook.EnrichCell(e.ctx, d, req("o"))
	if err != nil || r.Status() != "error" || r.Error == nil || *r.Error != "no_email" {
		t.Fatalf("output cell: %+v %v", r, err)
	}
	r, err = workbook.EnrichCell(e.ctx, d, req("ai"))
	if err != nil || r.Status() != "error" || r.Error == nil || *r.Error != "ai_runner_unavailable" {
		t.Fatalf("ai cell without a python worker: %+v %v", r, err)
	}
	if got := e.str(wsA, `SELECT enrichments::jsonb #>> '{ai,error}' FROM workbook_rows WHERE id = $1`, ids[0]); got != "ai_runner_unavailable" {
		t.Fatalf("ai error cell %q", got)
	}
}

func TestEmailEvidenceSurvivesCellRunAndReload(t *testing.T) {
	e := setup(t, wsA)
	const wb = "wb-email-evidence"
	ids := e.seed(wsA, wb, `[{"id":"em","type":"waterfall","name":"Email","target_field":"email","waterfall":["ddg_email"]}]`, 1, 0)
	pub := &recPub{}
	d := e.deps(newSim(t, nil), pub)
	d.FullRun = true
	d.Runner = &fakeRunner{fn: func(context.Context, string, providers.Input) (providers.Output, error) {
		return providers.Output{Extra: obj("email", "info@acme.example", "email_confidence", "generic")}, nil
	}}
	d.Verify = (&verifyLog{}).fn("catch_all")
	r, err := workbook.EnrichCell(e.ctx, d, workbook.CellRequest{WorkspaceID: wsA, WorkbookID: wb, RowID: int64(ids[0]), ColumnID: "em"})
	if err != nil {
		t.Fatal(err)
	}
	check := func(where string, v any) {
		t.Helper()
		raw, err := json.Marshal(v)
		var got map[string]any
		if err != nil || json.Unmarshal(raw, &got) != nil || got["value"] != "info@acme.example" ||
			got["email_confidence"] != "generic" || got["verify_status"] != "catch_all" {
			t.Fatalf("%s: lost email evidence: %s (%v)", where, raw, err)
		}
	}
	check("manual result", r)
	if len(pub.msgs) == 0 {
		t.Fatal("no cell update")
	}
	check("cell update", pub.msgs[len(pub.msgs)-1])
	if got := e.str(wsA, `SELECT cell_metadata->>'email_confidence' FROM workbook_enrichments WHERE workbook_id=$1 AND column_id='em'`, wb); got != "generic" {
		t.Fatalf("stored confidence %q", got)
	}
	s := &wbcrud.Service{Pool: e.pool, Leads: wbcrud.PGLeads{}}
	detail, err := s.Detail(e.ctx, wsA, wb, wbcrud.DetailParams{Page: 1, PageSize: 1})
	if err != nil {
		t.Fatal(err)
	}
	rows, _ := detail.Get("rows")
	overlays, _ := rows.([]any)[0].(*wbcrud.Obj).Get("enrichments")
	cell, _ := overlays.(*wbcrud.Obj).Get("em")
	check("reloaded workbook", cell)
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
