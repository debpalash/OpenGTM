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
