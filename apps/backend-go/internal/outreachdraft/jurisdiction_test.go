package outreachdraft

import (
	"context"
	"strings"
	"testing"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/wbcrud"
)

// A draft for a recipient in Germany or Austria is refused at creation (an early warning of the send
// path's hard stop). The refusal happens before any database access, so no transaction is needed.
func TestCreateRefusesGermanAndAustrianRecipients(t *testing.T) {
	_, create := loadVectors(t)
	var base *createCase
	for i := range create {
		if create[i].Error == "" {
			base = &create[i]
			break
		}
	}
	if base == nil {
		t.Fatal("no successful create vector")
	}
	for _, country := range []string{"Germany", "DE", "Deutschland", "Austria", "Österreich"} {
		src := tree(t, base.Source).(*wbcrud.Obj)
		src.Set("country", country)
		_, err := Create(context.Background(), nil, Request{WorkspaceID: "ws", ConversationID: "c", SourceActionID: base.SourceActionID,
			RequestedPersonID: base.Requested, AllowRisky: base.AllowRisky, IdempotencyKey: base.Key, Source: src})
		de, ok := err.(*Error)
		if !ok || !strings.Contains(de.Msg, "blocked:") || !strings.Contains(de.Msg, "consent required (UWG") {
			t.Fatalf("%s: err %v", country, err)
		}
	}
}
