//go:build integration

package copilot

import (
	"context"
	"encoding/json"
	"testing"
)

// The draft tool tells Engine.DraftCreated about a draft exactly once: when it is first saved, not when the
// tool refuses, and not when the same request is replayed. (The API turns that call into the
// "draft ready for review" phone notification.)
func TestDraftCreatedIsCalledOncePerSavedDraft(t *testing.T) {
	var f struct {
		Draft []toolCase `json:"draft"`
	}
	loadTools(t, "tools_outreach.json", &f)
	e := toolsSetup(t)
	ctx := context.Background()

	type call struct{ ws, id, person, company string }
	var calls []call
	eng := &Engine{DraftCreated: func(ws, id, person, company string) { calls = append(calls, call{ws, id, person, company}) }}

	saved, replayed, refused := 0, 0, 0
	for _, c := range f.Draft {
		before := len(calls)
		got, _, err := e.run(t, c, eng)
		if err != nil {
			t.Fatalf("%s: %v", c.Name, err)
		}
		var res struct {
			OK      bool   `json:"ok"`
			Reused  bool   `json:"reused"`
			DraftID string `json:"draft_id"`
			Person  string `json:"person_name"`
			Company string `json:"company"`
		}
		if err := json.Unmarshal([]byte(got), &res); err != nil {
			t.Fatalf("tool result is not JSON: %s", got)
		}
		told := calls[before:]
		switch {
		case !res.OK:
			refused++
			if len(told) != 0 {
				t.Fatalf("a refused draft was announced: %+v", told)
			}
		case res.Reused:
			replayed++
			if len(told) != 0 {
				t.Fatalf("a replayed draft was announced again: %+v", told)
			}
		default:
			saved++
			want := call{e.ws, res.DraftID, res.Person, res.Company}
			if len(told) != 1 || told[0] != want || res.DraftID == "" {
				t.Fatalf("a new draft: told %+v, want %+v", told, want)
			}
		}
	}
	if saved == 0 || replayed == 0 || refused == 0 {
		t.Fatalf("the recorded cases no longer cover saved/replayed/refused: %d/%d/%d", saved, replayed, refused)
	}
	var rows int
	if err := e.owner.QueryRow(ctx, `SELECT count(*) FROM outreach_drafts WHERE workspace_id = $1`, e.ws).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != len(calls) {
		t.Fatalf("%d drafts stored, %d announced", rows, len(calls))
	}
}
