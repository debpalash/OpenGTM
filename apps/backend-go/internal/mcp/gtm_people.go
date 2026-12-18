package mcp

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/leadtimeline"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/mcp/pyjson"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/records"
)

// People, record history and the lead timeline: who to talk to at an account,
// what changed on a record and where each fact came from, and everything that
// happened to a lead.

const (
	searchPeopleDefault = 10
	searchPeopleMax     = 100
	timelineDefault     = 50
	timelineMax         = 200
	maxRecordIDLen      = 256
)

var peopleSpecs = []ToolSpec{
	{
		Name: "search_people", Capability: CapRecordsRead,
		Description: "Search shared Person records in this workspace by name, title, email or any accepted field value, optionally only people at one Company record. Returns id, version, accepted fields and current company.",
		InputSchema: schema(nil,
			"query", strProp("Search text (name, title, email, any field value); empty lists all"),
			"company_id", strProp("Optional Company record id: only people employed there"),
			"limit", intProp("Max results (default 10, max 100)", searchPeopleDefault),
			"offset", intProp("Pagination offset (default 0)", 0),
		),
	},
	{
		Name: "get_person", Capability: CapRecordsRead,
		Description: "Read one shared Person record: accepted fields, version, employments (current and past), external ids, and which source owns each field.",
		InputSchema: schema([]string{"person_id"}, "person_id", strProp("Person record id")),
	},
	{
		Name: "get_record_history", Capability: CapRecordsRead,
		Description: "Field-level history of a Company or Person record, newest first (200 per page): each observed value, its source, when it was seen, and whether it was accepted. Use it to judge how fresh and trustworthy a fact is.",
		InputSchema: schema([]string{"record_type", "record_id"},
			"record_type", enumProp("Record type", []string{"company", "person"}),
			"record_id", strProp("Record id"),
			"before", intProp("Optional: only observations with id below this (next page)", 0),
		),
	},
	{
		Name: "get_lead_timeline", Capability: CapRecordsRead,
		Description: "Everything that happened to a lead, newest first: enrichment, status changes, signals, outreach sends, replies and bounces. Page with before and before_id from the previous answer.",
		InputSchema: schema([]string{"lead_id"},
			"lead_id", pyjson.NewObj("type", "integer", "description", "The lead ID"),
			"limit", intProp("Max items (default 50, max 200)", timelineDefault),
			"before", pyjson.NewObj("type", "number", "description", "Optional: next_before from the previous page"),
			"before_id", strProp("Optional: next_before_id from the previous page"),
		),
	},
}

func peopleReadTools(d Deps) []Tool {
	h := func(f func(context.Context, Deps, Ctx, Args) (string, error)) func(context.Context, Ctx, Args) (string, error) {
		return func(ctx context.Context, c Ctx, a Args) (string, error) { return f(ctx, d, c, a) }
	}
	return []Tool{
		{Name: "search_people", Capability: CapRecordsRead, Handler: h(searchPeople)},
		{Name: "get_person", Capability: CapRecordsRead, Handler: h(getPerson)},
		{Name: "get_record_history", Capability: CapRecordsRead, Handler: h(recordHistory)},
		{Name: "get_lead_timeline", Capability: CapRecordsRead, Handler: h(leadTimeline)},
	}
}

func searchPeople(ctx context.Context, d Deps, c Ctx, a Args) (string, error) {
	query, err := optString(a, "query", maxSearchArgLen)
	if err != nil {
		return "", err
	}
	companyID, err := optString(a, "company_id", maxRecordIDLen)
	if err != nil {
		return "", err
	}
	limit, err := limitArg(a, searchPeopleDefault, searchPeopleMax)
	if err != nil {
		return errJSON(err.Error()), nil
	}
	offset, ok, err := a.Int("offset")
	if err != nil || (ok && offset < 0) {
		return errJSON("offset must be a non-negative integer"), nil
	}
	var list records.List
	err = d.RunInWorkspace(ctx, c.WorkspaceID, func(tx pgx.Tx) error {
		var e error
		list, e = records.ListFilteredTx(ctx, tx, c.WorkspaceID, records.Person,
			records.ListOptions{Search: query, CompanyID: companyID, Limit: limit, Offset: int(offset)})
		return e
	})
	if err != nil {
		return recordsErr(err)
	}
	return marshal(map[string]any{"people": list.Records, "count": len(list.Records), "total": list.Total,
		"limit": list.Limit, "offset": list.Offset})
}

// recordsErr maps a records miss; everything else is masked by the pipeline.
func recordsErr(err error) (string, error) {
	if errors.Is(err, records.ErrNotFound) {
		return errJSON("Record not found"), nil
	}
	return "", err
}

func getPerson(ctx context.Context, d Deps, c Ctx, a Args) (string, error) {
	id, err := reqString(a, "person_id", maxRecordIDLen)
	if err != nil {
		return errJSON("A valid person_id is required"), nil
	}
	var rec records.Record
	err = d.RunInWorkspace(ctx, c.WorkspaceID, func(tx pgx.Tx) error {
		var e error
		rec, e = records.GetTx(ctx, tx, c.WorkspaceID, records.Person, id)
		return e
	})
	if errors.Is(err, records.ErrNotFound) {
		return errJSON("Person not found"), nil
	}
	if err != nil {
		return "", err
	}
	return marshal(rec)
}

func recordHistory(ctx context.Context, d Deps, c Ctx, a Args) (string, error) {
	kind, err := reqString(a, "record_type", 20)
	if err != nil || (kind != "company" && kind != "person") {
		return errJSON("record_type must be company or person"), nil
	}
	id, err := reqString(a, "record_id", maxRecordIDLen)
	if err != nil {
		return errJSON("A valid record_id is required"), nil
	}
	before, _, err := a.Int("before")
	if err != nil || before < 0 {
		return errJSON("before must be a non-negative integer"), nil
	}
	var obs []records.Observation
	err = d.RunInWorkspace(ctx, c.WorkspaceID, func(tx pgx.Tx) error {
		var e error
		obs, e = records.HistoryTx(ctx, tx, c.WorkspaceID, records.Kind(kind), id, before)
		return e
	})
	if errors.Is(err, records.ErrNotFound) {
		return errJSON("Record not found"), nil
	}
	if err != nil {
		return "", err
	}
	out := map[string]any{"record_type": kind, "record_id": id, "observations": obs, "count": len(obs)}
	if len(obs) == 200 {
		out["next_before"] = obs[len(obs)-1].ID
	}
	return marshal(out)
}

func leadTimeline(ctx context.Context, d Deps, c Ctx, a Args) (string, error) {
	id, ok, err := a.Int("lead_id")
	if err != nil {
		return "", err
	}
	if !ok {
		return errJSON("lead_id is required"), nil
	}
	limit, err := limitArg(a, timelineDefault, timelineMax)
	if err != nil {
		return errJSON(err.Error()), nil
	}
	var before *float64
	if v, present := a["before"]; present && v != nil {
		f, isNum := asFloat(v)
		if !isNum {
			return errJSON("before must be a number"), nil
		}
		before = &f
	}
	beforeID, err := optString(a, "before_id", 255)
	if err != nil {
		return "", err
	}
	var page leadtimeline.Page
	found := false
	err = d.RunInWorkspace(ctx, c.WorkspaceID, func(tx pgx.Tx) error {
		lead, e := d.LeadPort().ByID(ctx, tx, id) // scoped: another workspace's lead is a miss
		if e != nil || lead == nil {
			return e
		}
		found = true
		page, e = leadtimeline.Build(ctx, tx, c.WorkspaceID, *lead, limit, before, beforeID)
		return e
	})
	if err != nil {
		return "", err
	}
	if !found {
		return errJSON("Lead not found"), nil
	}
	b, err := json.Marshal(page)
	if err != nil {
		return "", err
	}
	return `{"lead_id":` + itoa(int(id)) + `,` + string(b[1:]), nil
}
