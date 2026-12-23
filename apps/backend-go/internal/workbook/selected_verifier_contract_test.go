package workbook

import (
	"testing"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/manifest"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/queue"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/spend"
)

func TestSelectedVerifierSpendContractTracksCheckedAddress(t *testing.T) {
	cols := mustColumns(t, `[{"id":"verify","type":"waterfall","target_field":"email_verify","waterfall":["check"]}]`)
	rs := runState{claim: &queue.Claim{ID: 17}, p: &runPayload{WorkspaceID: "ws", WorkbookID: "wb", Manifests: map[string]manifest.Manifest{"check": {}}}}
	lead := map[string]any{contractInputsKey: map[string]any{"company": "Acme"}, "email": "first@example.com"}
	first := rs.buildReservation("check", lead, cols[0], "row:1", 100, 100)
	_, firstHash, err := spend.ContractHash(first)
	if err != nil {
		t.Fatal(err)
	}
	lead["email"] = "second@example.com"
	second := rs.buildReservation("check", lead, cols[0], "row:1", 100, 100)
	_, secondHash, err := spend.ContractHash(second)
	if err != nil {
		t.Fatal(err)
	}
	if firstHash == secondHash {
		t.Fatal("different checked addresses must not reuse the same paid verification result")
	}
}

func TestNativeVerifierSpendContractSurvivesResume(t *testing.T) {
	cols := mustColumns(t, `[{"id":"verify","name":"Email Verify","type":"waterfall","target_field":"email_verify","waterfall":["debounce"]}]`)
	rs := runState{claim: &queue.Claim{ID: 17}, p: &runPayload{WorkspaceID: "ws", WorkbookID: "wb"}}
	contract := func(enrichments, email string) string {
		t.Helper()
		lead, err := rowExecutionData(1, nil, []byte(`{"company":"Acme"}`), []byte(enrichments), cols)
		if err != nil {
			t.Fatal(err)
		}
		lead["email"] = email
		r := rs.buildReservation("debounce", lead, cols[0], "row:1", 100, 100)
		_, hash, err := spend.ContractHash(r)
		if err != nil {
			t.Fatal(err)
		}
		return hash
	}
	const done = `{"verify":{"status":"complete","value":"valid"}}`
	first := contract("{}", "first@example.com")
	if first != contract(done, "first@example.com") {
		t.Fatal("a saved verdict changed the contract for the same address")
	}
	if first == contract(done, "second@example.com") {
		t.Fatal("a different checked address must still change the contract")
	}
}
