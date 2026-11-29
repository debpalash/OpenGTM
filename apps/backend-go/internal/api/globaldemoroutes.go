package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/db/gen"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/demoseed"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/tenancy"
	"github.com/jackc/pgx/v5"
)

// Workspace IDs are server-generated. Only this path assigns the demo prefix.
// Each installation gets a fresh ID so stale tabs cannot act on a reinstall.
const globalDemoPrefix = "demo100-"

func (w wsRoutes) installGlobalDemo(rw http.ResponseWriter, r *http.Request) {
	if ssoScope(r) != "" {
		httpx.Detail(rw, http.StatusForbidden, "Workspace access denied")
		return
	}
	ctx, uid := r.Context(), userID(r)
	id, err := uuid4()
	if err != nil {
		w.fail(rw, "demo id")
		return
	}
	id = globalDemoPrefix + id
	result := id
	err = tenancy.InWorkspace(ctx, w.d.Pool, id, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(716021,$1)`, uid); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `SELECT w.id FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id AND m.user_id=w.owner_id
    WHERE w.owner_id=$1 AND w.id LIKE 'demo100-%' LIMIT 1`, uid).Scan(&result)
		if err == nil {
			if _, err = tx.Exec(ctx, `SELECT set_config('app.workspace_id',$1,true)`, result); err != nil {
				return err
			}
			return demoseed.RefreshGlobal(ctx, tx, result)
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		result = id
		now := nowEpoch()
		q := gen.New(tx)
		if _, err = q.InsertWorkspace(ctx, gen.InsertWorkspaceParams{ID: id, Name: demoseed.GlobalName, Slug: fmt.Sprintf("global-100-%s", id), Description: "Personal demo workspace. Removing it deletes its contents.", Icon: "🌐", OwnerID: uid, Now: now}); err != nil {
			return err
		}
		if err = q.UpsertOwnerMember(ctx, gen.UpsertOwnerMemberParams{WorkspaceID: id, UserID: uid, Now: now}); err != nil {
			return err
		}
		book, err := uuid4()
		if err != nil {
			return err
		}
		seq, err := uuid4()
		if err != nil {
			return err
		}
		return demoseed.InstallGlobal(ctx, tx, id, book, seq)
	})
	if err != nil {
		w.d.logger().Error("global demo installation failed", "error", err)
		w.fail(rw, "demo install")
		return
	}
	httpx.WriteJSON(rw, http.StatusOK, map[string]string{"id": result})
}

var errDemoBusy = errors.New("demo has active jobs")

func clearGlobalDemo(ctx context.Context, tx pgx.Tx, ws string, uid int32) error {
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(716021,$1)`, uid); err != nil {
		return err
	}
	var busy bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM jobs WHERE workspace_id=$1 AND status='processing')`, ws).Scan(&busy); err != nil {
		return err
	}
	if busy {
		return errDemoBusy
	}
	// Rows in these tenant tables have independent lifetimes from the workspace row.
	for _, table := range []string{"outreach_schedules", "outreach_inbound_schedules", "jobs", "outreach_sends", "outreach_enrollments", "outreach_sequences", "outreach_drafts", "outreach_suppressions", "workbooks", "audience_membership_events", "audience_members", "watch_subscriptions", "signals", "playbook_results", "destination_deliveries", "destination_inbound_receipts", "leads", "legacy_record_links", "person_entities", "company_entities", "record_external_identities", "record_field_owners", "record_observations"} {
		if _, err := tx.Exec(ctx, "DELETE FROM "+table+" WHERE workspace_id=$1", ws); err != nil {
			return err
		}
	}
	return nil
}
