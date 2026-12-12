package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/db/gen"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/mcp/pyjson"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/records"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/runplan"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/vendorcatalog"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/wbcrud"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/workbook"
)

// Read-only tools (records:read, so the leads:read-only Python parity token sets
// keep their exact tools/list) added after the original 15-tool Python catalog: they have no
// Python twin, so they are appended to publicSpecs (not to the generated Specs).
// They read through Deps.RunInWorkspace bound to the token's workspace and need
// no write capability or role floor.
const (
	listWorkbooksDefaultLimit = 50
	listWorkbooksMaxLimit     = 200
	searchCompaniesDefault    = 10
	searchCompaniesMax        = 100
)

var extraReadSpecs = []ToolSpec{
	{
		Name: "list_workbooks", Capability: CapRecordsRead,
		Description: "List the workbooks in this workspace (id, name, status, row counts, last update), most recently updated first.",
		InputSchema: pyjson.NewObj("type", "object", "properties", pyjson.NewObj(
			"limit", pyjson.NewObj("type", "integer", "description", "Max workbooks (default 50, max 200)", "default", int64(listWorkbooksDefaultLimit)),
		)),
	},
	{
		Name: "get_run_status", Capability: CapRecordsRead,
		Description: "Get the run state of a workbook: status (draft, running, completed, ...), total and completed rows, and the last run time.",
		InputSchema: pyjson.NewObj("type", "object", "properties", pyjson.NewObj(
			"workbook_id", pyjson.NewObj("type", "string", "description", "The workbook ID"),
		), "required", []any{"workbook_id"}),
	},
	{
		Name: "estimate_run_cost", Capability: CapRecordsRead,
		Description: "Estimate the provider spend of running a workbook before it starts: per-column worst and best case USD from the vendor price catalog. Estimates are not an invoice or a spend ceiling.",
		InputSchema: pyjson.NewObj("type", "object", "properties", pyjson.NewObj(
			"workbook_id", pyjson.NewObj("type", "string", "description", "The workbook ID"),
			"view_id", pyjson.NewObj("type", "string", "description", "Optional saved view to scope the row count"),
			"search", pyjson.NewObj("type", "string", "description", "Optional row search to scope the row count"),
		), "required", []any{"workbook_id"}),
	},
	{
		Name: "search_companies", Capability: CapRecordsRead,
		Description: "Search shared Company records in this workspace by name or any accepted field value. Returns id, version and accepted fields.",
		InputSchema: pyjson.NewObj("type", "object", "properties", pyjson.NewObj(
			"query", pyjson.NewObj("type", "string", "description", "Search text (company name, domain, any field value); empty lists all"),
			"limit", pyjson.NewObj("type", "integer", "description", "Max results (default 10, max 100)", "default", int64(searchCompaniesDefault)),
			"offset", pyjson.NewObj("type", "integer", "description", "Pagination offset (default 0)", "default", int64(0)),
		)),
	},
}

func extraReadTools(d Deps) []Tool {
	return []Tool{
		{Name: "list_workbooks", Capability: CapRecordsRead, Handler: func(ctx context.Context, c Ctx, a Args) (string, error) {
			return listWorkbooks(ctx, d, c, a)
		}},
		{Name: "get_run_status", Capability: CapRecordsRead, Handler: func(ctx context.Context, c Ctx, a Args) (string, error) {
			return getRunStatus(ctx, d, c, a)
		}},
		{Name: "estimate_run_cost", Capability: CapRecordsRead, Handler: func(ctx context.Context, c Ctx, a Args) (string, error) {
			return estimateRunCost(ctx, d, c, a)
		}},
		{Name: "search_companies", Capability: CapRecordsRead, Handler: func(ctx context.Context, c Ctx, a Args) (string, error) {
			return searchCompanies(ctx, d, c, a)
		}},
	}
}

func isoOrNil(t *time.Time) any {
	if t == nil {
		return nil
	}
	return t.UTC().Format("2006-01-02T15:04:05")
}

// boundedLimit reads an optional positive integer limit capped at max.
func boundedLimit(a Args, def, max int64) (int64, string) {
	n, ok, err := a.Int("limit")
	if err != nil || (ok && n < 1) {
		return 0, "limit must be a positive integer"
	}
	if !ok {
		return def, ""
	}
	return min(n, max), ""
}

func listWorkbooks(ctx context.Context, d Deps, c Ctx, a Args) (string, error) {
	limit, msg := boundedLimit(a, listWorkbooksDefaultLimit, listWorkbooksMaxLimit)
	if msg != "" {
		return errJSON(msg), nil
	}
	var wbs []wbcrud.Workbook
	err := d.RunInWorkspace(ctx, c.WorkspaceID, func(tx pgx.Tx) error {
		rows, e := gen.New(tx).ListWorkbooks(ctx, c.WorkspaceID)
		if e != nil {
			return e
		}
		for _, r := range rows {
			if int64(len(wbs)) >= limit {
				break
			}
			w, e := wbcrud.FromRow(r)
			if e != nil {
				return e
			}
			wbs = append(wbs, w)
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	out := make([]any, 0, len(wbs))
	for _, w := range wbs {
		out = append(out, pyjson.NewObj(
			"id", w.ID, "name", w.Name, "description", w.Description, "status", w.Status,
			"source_type", w.SourceType, "columns", int64(len(w.Columns)),
			"total_rows", int64(w.TotalRows), "completed_rows", int64(w.CompletedRows),
			"updated_at", isoOrNil(w.UpdatedAt),
		))
	}
	return dump(pyjson.NewObj("workbooks", out, "count", int64(len(out))))
}

// ownedWorkbook loads workbook_id (required string) under c's workspace.
// A non-empty msg is the tool-level error to return.
func ownedWorkbook(ctx context.Context, tx pgx.Tx, c Ctx, a Args) (wb wbcrud.Workbook, id, msg string, err error) {
	id, ok, aerr := a.String("workbook_id")
	if aerr != nil {
		return wb, "", "workbook_id must be a string", nil
	}
	if !ok || id == "" {
		return wb, "", "workbook_id is required", nil
	}
	if len(id) > maxWorkbookIDLen {
		return wb, "", msgWorkbookIDLength, nil
	}
	svc := &wbcrud.Service{Leads: wbcrud.PGLeads{}}
	wb, err = svc.Owned(ctx, tx, c.WorkspaceID, id, false)
	if errors.Is(err, wbcrud.ErrNotFound) {
		return wb, id, "Workbook not found", nil
	}
	return wb, id, "", err
}

func getRunStatus(ctx context.Context, d Deps, c Ctx, a Args) (string, error) {
	var out *pyjson.Obj
	var msg string
	err := d.RunInWorkspace(ctx, c.WorkspaceID, func(tx pgx.Tx) error {
		wb, id, m, e := ownedWorkbook(ctx, tx, c, a)
		if e != nil || m != "" {
			msg = m
			return e
		}
		pct := 0.0
		if wb.TotalRows > 0 {
			pct = float64(wb.CompletedRows) / float64(wb.TotalRows) * 100
			pct = float64(int(pct*10+0.5)) / 10
		}
		out = pyjson.NewObj("workbook_id", id, "name", wb.Name, "status", wb.Status,
			"running", wb.Status == "running", "total_rows", int64(wb.TotalRows),
			"completed_rows", int64(wb.CompletedRows), "progress_pct", pct,
			"last_run_at", isoOrNil(wb.LastRunAt))
		return nil
	})
	if err != nil {
		return "", err
	}
	if msg != "" {
		return errJSON(msg), nil
	}
	return dump(out)
}

func estimateRunCost(ctx context.Context, d Deps, c Ctx, a Args) (string, error) {
	viewID, _, err := a.String("view_id")
	if err != nil {
		return "", err
	}
	search, _, err := a.String("search")
	if err != nil {
		return "", err
	}
	if err := checkLen("search", search, 500); err != nil {
		return "", err
	}
	var payload []byte
	var msg string
	err = d.RunInWorkspace(ctx, c.WorkspaceID, func(tx pgx.Tx) error {
		wb, id, m, e := ownedWorkbook(ctx, tx, c, a)
		if e != nil || m != "" {
			msg = m
			return e
		}
		svc := &wbcrud.Service{Leads: wbcrud.PGLeads{}}
		rows, e := svc.CountRows(ctx, tx, wb, viewID, search)
		if e != nil {
			var g *wbcrud.GuardError
			if errors.As(e, &g) {
				msg = g.Detail
				return nil
			}
			return e
		}
		byCol, order, e := estimateChains(wb.Columns)
		if e != nil {
			return e
		}
		res := vendorcatalog.EstimateRunCost(rows, byCol, order)
		res.Set("workbook_id", id)
		payload, e = json.Marshal(res)
		return e
	})
	if err != nil {
		return "", err
	}
	if msg != "" {
		return errJSON(msg), nil
	}
	return string(payload), nil
}

// enrichmentColTypes is enrichment.ENRICHMENT_COL_TYPES (kept in step with the
// REST estimate in internal/api/workbookestimate.go).
var enrichmentColTypes = map[string]bool{"enrichment": true, "waterfall": true, "ai_formula": true, "research": true,
	"agent": true, "http": true, "formula": true, "output": true}

func nonEmptyString(v any) (string, bool) {
	s, ok := v.(string)
	return s, ok && s != ""
}

// estimateChains is the providers_by_col loop of estimate_run, the same rule as
// the REST route GET /api/workbooks/{id}/run/estimate: an explicit (even empty)
// waterfall disables provider selection, an absent or null one falls back to
// the single provider or the target's default waterfall.
func estimateChains(cols []wbcrud.Column) (map[string][]string, []string, error) {
	byCol := map[string][]string{}
	var order []string
	for _, col := range cols {
		typ, _ := col.Get("type").(string)
		if !enrichmentColTypes[typ] {
			continue
		}
		id, _ := nonEmptyString(col.Get("id"))
		target, ok := nonEmptyString(col.Get("target_field"))
		if !ok {
			if target, ok = nonEmptyString(col.Get("lead_field")); !ok {
				target = id
			}
		}
		var chain []string
		if wf, present := col.Lookup("waterfall"); present && wf != nil {
			if o, isObj := wf.(*wbcrud.Obj); isObj {
				wf = map[string]any{}
				chain = o.Keys()
			}
			if chain == nil {
				names, err := runplan.WaterfallNames(wf)
				if err != nil {
					return nil, nil, err
				}
				chain = names
			}
		} else if p, ok := nonEmptyString(col.Get("provider")); ok {
			chain = []string{p}
		} else {
			chain = workbook.DefaultWaterfall(target)
		}
		key := id
		if key == "" {
			key = target
		}
		if _, seen := byCol[key]; !seen {
			order = append(order, key)
		}
		byCol[key] = chain
	}
	return byCol, order, nil
}

func searchCompanies(ctx context.Context, d Deps, c Ctx, a Args) (string, error) {
	query, _, err := a.String("query")
	if err != nil {
		return "", err
	}
	if err := checkLen("query", query, maxSearchArgLen); err != nil {
		return "", err
	}
	limit, msg := boundedLimit(a, searchCompaniesDefault, searchCompaniesMax)
	if msg != "" {
		return errJSON(msg), nil
	}
	offset, ok, err := a.Int("offset")
	if err != nil || (ok && offset < 0) {
		return errJSON("offset must be a non-negative integer"), nil
	}
	var list records.List
	err = d.RunInWorkspace(ctx, c.WorkspaceID, func(tx pgx.Tx) error {
		var e error
		list, e = records.ListFilteredTx(ctx, tx, c.WorkspaceID, records.Company, records.ListOptions{Search: query, Limit: int(limit), Offset: int(offset)})
		return e
	})
	if err != nil {
		return "", err
	}
	b, err := json.Marshal(struct {
		Companies []records.Record `json:"companies"`
		Count     int              `json:"count"`
		Total     int64            `json:"total"`
		Limit     int              `json:"limit"`
		Offset    int              `json:"offset"`
	}{list.Records, len(list.Records), list.Total, list.Limit, list.Offset})
	return string(b), err
}
