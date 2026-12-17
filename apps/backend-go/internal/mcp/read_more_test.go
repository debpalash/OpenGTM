package mcp

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"testing"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/mcp/pyjson"
)

var extraReadNames = []string{"estimate_run_cost", "get_run_status", "list_workbooks", "search_companies"}

func TestExtraReadToolsRegisteredAndCataloged(t *testing.T) {
	r := BuildRegistry(Deps{})
	var got []string
	for _, tl := range extraReadTools(Deps{}) {
		got = append(got, tl.Name)
		if _, ok := r.Reads[tl.Name]; !ok {
			t.Fatalf("%s is not in the registry as a read tool", tl.Name)
		}
		if WriteCaps[tl.Capability] {
			t.Fatalf("%s must be a read tool, has capability %s", tl.Name, tl.Capability)
		}
	}
	sort.Strings(got)
	if strings.Join(got, ",") != strings.Join(extraReadNames, ",") {
		t.Fatalf("extra read tools %v", got)
	}
	// They are public specs, after the 15 generated ones and get_company.
	var cat []string
	for _, s := range publicSpecs[len(Specs)+1 : len(Specs)+1+len(extraReadSpecs)] {
		cat = append(cat, s.Name)
	}
	sort.Strings(cat)
	if strings.Join(cat, ",") != strings.Join(extraReadNames, ",") {
		t.Fatalf("catalog extras %v", cat)
	}
}

func TestExtraReadToolsVisibleOnlyWithRecordsRead(t *testing.T) {
	s := NewServer(Deps{}, BuildRegistry(Deps{}))
	names := func(c Ctx) string {
		var b strings.Builder
		raw, _ := pyjson.Dumps(s.List(c), 0)
		var items []struct {
			Name string `json:"name"`
		}
		if err := json.Unmarshal(raw, &items); err != nil {
			t.Fatal(err)
		}
		for _, x := range items {
			b.WriteString(x.Name + ",")
		}
		return b.String()
	}
	if got := names(Ctx{Capabilities: ReadCaps}); strings.Contains(got, "list_workbooks") {
		t.Fatalf("leads:read-only token sees records tools: %s", got)
	}
	got := names(Ctx{Capabilities: capSet(CapRecordsRead)})
	for _, n := range extraReadNames {
		if !strings.Contains(got, n+",") {
			t.Fatalf("records:read token does not see %s: %s", n, got)
		}
	}
}

func TestExtraReadToolsArgumentValidation(t *testing.T) {
	d := Deps{InWorkspace: nilTxRunner}
	c := Ctx{WorkspaceID: "ws-x", Capabilities: AllCaps}
	run := func(name string, a Args) (string, error) {
		for _, tl := range extraReadTools(d) {
			if tl.Name == name {
				return tl.Handler(context.Background(), c, a)
			}
		}
		t.Fatalf("no tool %s", name)
		return "", nil
	}
	for _, tc := range []struct {
		tool string
		args Args
		want string
	}{
		{"get_run_status", Args{}, "workbook_id is required"},
		{"get_run_status", Args{"workbook_id": 7}, "workbook_id must be a string"},
		{"get_run_status", Args{"workbook_id": strings.Repeat("x", 65)}, "at most 64"},
		{"estimate_run_cost", Args{}, "workbook_id is required"},
		{"list_workbooks", Args{"limit": 0}, "limit must be a positive integer"},
		{"search_companies", Args{"limit": -1}, "limit must be a positive integer"},
		{"search_companies", Args{"offset": -1}, "offset must be a non-negative integer"},
	} {
		got, err := run(tc.tool, tc.args)
		if err != nil || !strings.Contains(got, tc.want) {
			t.Errorf("%s %v: %q %v", tc.tool, tc.args, got, err)
		}
	}
	// Mistyped / oversized strings are ArgErrors (safe text), not internal errors.
	if _, err := run("search_companies", Args{"query": 5}); err == nil {
		t.Error("non-string query accepted")
	}
	if _, err := run("search_companies", Args{"query": strings.Repeat("q", maxSearchArgLen+1)}); err == nil {
		t.Error("oversized query accepted")
	}
	if _, err := run("estimate_run_cost", Args{"workbook_id": "w", "search": 1}); err == nil {
		t.Error("non-string search accepted")
	}
}

func TestExtraReadToolsUnavailableWithoutDatabase(t *testing.T) {
	c := Ctx{WorkspaceID: "ws-x", Capabilities: AllCaps}
	for _, tl := range extraReadTools(Deps{}) {
		_, err := tl.Handler(context.Background(), c, Args{"workbook_id": "w"})
		if !IsUnavailable(err) {
			t.Errorf("%s without a database: %v", tl.Name, err)
		}
	}
}
