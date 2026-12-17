package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/mcp/pyjson"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/records"
	"github.com/jackc/pgx/v5"
)

// Legacy Specs is generated and defines the original wire-order fixtures.
var publicSpecs = append(append(Specs[:len(Specs):len(Specs)], ToolSpec{
	Name: "get_company", Capability: CapRecordsRead,
	Description: "Read accepted fields and version for a shared Company in this workspace.",
	InputSchema: pyjson.NewObj("type", "object", "properties", pyjson.NewObj(
		"company_id", pyjson.NewObj("type", "string", "description", "Shared Company record ID"),
	), "required", []any{"company_id"}),
}), append(extraReadSpecs[:len(extraReadSpecs):len(extraReadSpecs)], gtmSpecs()...)...)

func companyTool(d Deps) Tool {
	return Tool{Name: "get_company", Capability: CapRecordsRead, Handler: func(ctx context.Context, c Ctx, a Args) (string, error) {
		id, ok, err := a.String("company_id")
		if err != nil || !ok || strings.TrimSpace(id) == "" || len(id) > 256 {
			return errJSON("A valid company_id is required"), nil
		}
		var company records.Record
		err = d.RunInWorkspace(ctx, c.WorkspaceID, func(tx pgx.Tx) error {
			var readErr error
			company, readErr = records.CompanySummary(ctx, tx, c.WorkspaceID, id)
			return readErr
		})
		if errors.Is(err, records.ErrNotFound) {
			return errJSON("Company not found"), nil
		}
		if err != nil {
			return "", err
		}
		payload, err := json.Marshal(company)
		return string(payload), err
	}}
}
