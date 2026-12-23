package workbook

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/automationhook"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/db/gen"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/manifest"
)

// cellWrite is the argument list of enrichment._set_enrichment for the
// waterfall branch (no research/verify/provenance metadata).
type cellWrite struct {
	WorkspaceID, WorkbookID string
	LeadID                  int32
	RowID                   int32
	ColumnID                string
	Value                   *string
	Status                  string
	Provider                *string
	Error                   *string
	Skipped                 []skippedProvider
	// Raw is the non-string Python value kept in the row overlay (the table
	// column holds its json.dumps text); Meta is cell_metadata (research).
	Raw                      any
	HasRaw                   bool
	Meta                     map[string]any
	VerificationSelected     bool
	InvalidateIfEmailChanged bool
	// Provenance is the per-fact provenance of a produced value (cell_metadata mirror and overlay).
	Provenance *Provenance
}

func textOf(s *string) pgtype.Text {
	if s == nil {
		return pgtype.Text{}
	}
	return pgtype.Text{String: *s, Valid: true}
}

func anyOf(s *string) any {
	if s == nil {
		return nil
	}
	return *s
}

func (w cellWrite) skippedJSON() []map[string]string {
	out := make([]map[string]string, 0, len(w.Skipped))
	for _, s := range w.Skipped {
		out = append(out, map[string]string{"provider": s.Provider, "reason": s.Reason})
	}
	return out
}

// overlayCell is the dict mirrored into workbook_rows.enrichments[column_id]:
// {"value","status","provider","error"} plus skipped_providers when present.
func (w cellWrite) overlayCell() map[string]any {
	cell := map[string]any{
		"value": anyOf(w.Value), "status": w.Status,
		"provider": anyOf(w.Provider), "error": anyOf(w.Error),
	}
	if w.HasRaw {
		cell["value"] = w.Raw
	}
	if v, ok := w.Meta["verify"].(map[string]any); ok && manifest.PyTruthy(v["status"]) {
		cell["verify_status"] = v["status"]
		if email, ok := v["email"].(string); w.VerificationSelected && ok && email != "" {
			cell["verification_email"] = email
		}
	}
	if confidence, ok := w.Meta["email_confidence"].(string); ok {
		cell["email_confidence"] = confidence
	}
	if w.Provenance != nil {
		cell["provenance"] = *w.Provenance
	}
	if r, ok := w.Meta["research"].(map[string]any); ok {
		cell["research"] = r
	}
	if len(w.Skipped) > 0 {
		cell["skipped_providers"] = w.skippedJSON()
	}
	if a, ok := w.Meta["attempts"]; ok {
		cell["attempts"] = a
	}
	return cell
}

// setEnrichment ports _set_enrichment: upsert the (workbook, lead, column)
// overlay row and mirror the cell into the workbook row's enrichments JSON.
// The caller owns the transaction (and the lease re-check that precedes it).
func setEnrichment(ctx context.Context, tx pgx.Tx, w cellWrite) error {
	_, _, err := setEnrichmentChange(ctx, tx, w)
	return err
}

// keepValueOnFailure is the re-run guard: an error or miss result for a cell that already has a complete value
// does not replace it. The old value, status and provider stay; the failed attempt is recorded in the cell's
// metadata (cell_metadata.last_failed_attempt, mirrored on the overlay cell). kept is false when the cell had no
// complete value, and the caller writes the error as usual.
func keepValueOnFailure(ctx context.Context, q *gen.Queries, w cellWrite) (kept bool, err error) {
	if w.Status != "error" {
		return false, nil
	}
	at := map[string]any{"status": "error", "error": anyOf(w.Error), "at": time.Now().UTC().Format(time.RFC3339)}
	if len(w.Skipped) > 0 {
		at["skipped_providers"] = w.skippedJSON()
	}
	raw, err := json.Marshal(at)
	if err != nil {
		return false, err
	}
	n, err := q.NoteFailedAttempt(ctx, gen.NoteFailedAttemptParams{Attempt: raw, WorkbookID: w.WorkbookID,
		WorkspaceID: w.WorkspaceID, LeadID: w.LeadID, ColumnID: w.ColumnID})
	if err != nil || n == 0 {
		return false, err
	}
	// The update above locks the enrichment. Its metadata also exists for
	// legacy lead rows, which have no workbook_rows overlay.
	if w.InvalidateIfEmailChanged {
		previous, err := q.GetOutputCellClaim(ctx, gen.GetOutputCellClaimParams{
			ColumnID: w.ColumnID, LeadID: w.LeadID, WorkbookID: w.WorkbookID, WorkspaceID: w.WorkspaceID,
		})
		if err != nil {
			return false, err
		}
		meta, _ := jsonObject([]byte(previous.CellMetadata))
		oldVerify, _ := meta["verify"].(map[string]any)
		oldEmail, _ := oldVerify["email"].(string)
		verify, _ := w.Meta["verify"].(map[string]any)
		newEmail, _ := verify["email"].(string)
		if oldEmail == "" || newEmail == "" || oldEmail != newEmail {
			return false, nil
		}
	}
	return true, q.NoteFailedAttemptOverlay(ctx, gen.NoteFailedAttemptOverlayParams{Attempt: raw, ColumnID: w.ColumnID,
		RowID: w.RowID, WorkbookID: w.WorkbookID, WorkspaceID: w.WorkspaceID})
}

// rowChange is one on_row_changed delta: a complete cell whose prior overlay value differs.
type rowChange struct {
	rowID    int64
	field    string
	old, new any
}

// decodeNumber decodes JSON with UseNumber so integers beyond 2^53 and the int/float
// distinction survive (Python's json keeps them).
func decodeNumber(raw []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	return v, nil
}

// priorCellValue is `_prev.get("value") if isinstance(_prev, dict) else _prev`.
func priorCellValue(ctx context.Context, q *gen.Queries, w cellWrite) (any, error) {
	cell, err := q.GetRowOverlayCell(ctx, gen.GetRowOverlayCellParams{
		ColumnID: w.ColumnID, RowID: w.RowID, WorkbookID: w.WorkbookID, WorkspaceID: w.WorkspaceID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	prev, err := decodeNumber([]byte(cell))
	if err != nil {
		return nil, nil // unreadable prior cell: treated as absent, like Python's broad except
	}
	if m, ok := prev.(map[string]any); ok {
		return m["value"], nil
	}
	return prev, nil
}

// setEnrichmentChange is setEnrichment that also reports the on_row_changed delta (status
// complete and str(old) != str(new)); nil when there is none or the row no longer exists.
func setEnrichmentChange(ctx context.Context, tx pgx.Tx, w cellWrite) (change *rowChange, kept bool, err error) {
	q := gen.New(tx)
	if kept, err = keepValueOnFailure(ctx, q, w); err != nil || kept {
		return nil, kept, err
	}
	change, err = writeEnrichment(ctx, q, w)
	return change, false, err
}

func writeEnrichment(ctx context.Context, q *gen.Queries, w cellWrite) (*rowChange, error) {
	var old any
	if w.Status == "complete" {
		var err error
		if old, err = priorCellValue(ctx, q, w); err != nil {
			return nil, err
		}
	}
	var meta []byte
	if len(w.Skipped) > 0 || len(w.Meta) > 0 || w.Provenance != nil {
		m := make(map[string]any, len(w.Meta)+2)
		for k, v := range w.Meta {
			m[k] = v
		}
		if w.Provenance != nil {
			m["provenance"] = *w.Provenance
		}
		if len(w.Skipped) > 0 {
			m["skipped_providers"] = w.skippedJSON()
		}
		var err error
		if meta, err = json.Marshal(m); err != nil {
			return nil, err
		}
	}
	if err := q.UpsertEnrichment(ctx, gen.UpsertEnrichmentParams{
		WorkbookID: w.WorkbookID, WorkspaceID: w.WorkspaceID, LeadID: w.LeadID, ColumnID: w.ColumnID,
		Value: textOf(w.Value), Status: w.Status, Provider: textOf(w.Provider), Error: textOf(w.Error),
		CellMetadata: meta,
	}); err != nil {
		return nil, err
	}
	cell, err := json.Marshal(w.overlayCell())
	if err != nil {
		return nil, err
	}
	// Zero rows affected (row deleted mid-run) is silent, like Python's
	// `if wr is not None`.
	n, err := q.MergeRowOverlay(ctx, gen.MergeRowOverlayParams{
		ColumnID: w.ColumnID, Cell: cell, RowID: w.RowID, WorkbookID: w.WorkbookID, WorkspaceID: w.WorkspaceID,
	})
	if err != nil || n == 0 || w.Status != "complete" {
		return nil, err
	}
	var nv any
	if w.HasRaw {
		nv = w.Raw
	} else if w.Value != nil {
		nv = *w.Value
	}
	if automationhook.PyStr(old) == automationhook.PyStr(nv) {
		return nil, nil
	}
	return &rowChange{rowID: int64(w.RowID), field: w.ColumnID, old: old, new: nv}, nil
}
