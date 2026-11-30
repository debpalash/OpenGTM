package push

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// MaxDevicesPerUser caps one account's registered devices in a workspace; registering another replaces the
// one that has gone longest without re-registering.
const MaxDevicesPerUser = 20

// Device is a push_devices row. Every query here runs in a workspace transaction (tenancy.InWorkspace), so
// row-level security confines it to that workspace.
type Device struct {
	ID     string
	UserID int32
	// SessionID is the device session that registered the token; "" for a token that names none.
	SessionID   string
	Platform    string
	Token       string
	Origin      string
	Events      []string
	ShowDetails bool
}

// Upsert registers d for the workspace, or updates the row that already holds its token. The token then
// belongs to d.UserID: a phone handed to another account stops notifying the previous one.
func Upsert(ctx context.Context, tx pgx.Tx, workspaceID string, d Device) (Device, error) {
	if d.Events == nil {
		d.Events = []string{}
	}
	err := tx.QueryRow(ctx, `INSERT INTO push_devices (workspace_id, user_id, platform, token, origin, events, show_details, session_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, NULLIF($8, ''))
		ON CONFLICT (workspace_id, token) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform,
			origin = EXCLUDED.origin, events = EXCLUDED.events, show_details = EXCLUDED.show_details,
			session_id = EXCLUDED.session_id, updated_at = now()
		RETURNING id::text`, workspaceID, d.UserID, d.Platform, d.Token, d.Origin, d.Events, d.ShowDetails, d.SessionID).Scan(&d.ID)
	if err != nil {
		return Device{}, err
	}
	_, err = tx.Exec(ctx, `DELETE FROM push_devices WHERE workspace_id = $1 AND id IN (
		SELECT id FROM push_devices WHERE workspace_id = $1 AND user_id = $2 AND id <> $3::uuid
		ORDER BY updated_at DESC, id OFFSET $4)`, workspaceID, d.UserID, d.ID, MaxDevicesPerUser-1)
	return d, err
}

// DeleteToken removes the user's registration of token in the workspace and reports whether there was one.
func DeleteToken(ctx context.Context, tx pgx.Tx, workspaceID string, userID int32, token string) (int64, error) {
	tag, err := tx.Exec(ctx, `DELETE FROM push_devices WHERE workspace_id = $1 AND user_id = $2 AND token = $3`,
		workspaceID, userID, token)
	return tag.RowsAffected(), err
}

// Subscribed lists the workspace's devices that asked for event, whose owner is still a member (or the
// owner) of the workspace, and whose device session has not been signed out, revoked or left to expire.
func Subscribed(ctx context.Context, tx pgx.Tx, workspaceID, event string) ([]Device, error) {
	rows, err := tx.Query(ctx, `SELECT d.id::text, d.user_id, d.platform, d.token, d.origin, d.events, d.show_details
		FROM push_devices d
		WHERE d.workspace_id = $1 AND $2 = ANY(d.events)
		  AND (EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = d.workspace_id AND m.user_id = d.user_id)
		    OR EXISTS (SELECT 1 FROM workspaces w WHERE w.id = d.workspace_id AND w.owner_id = d.user_id))
		  AND (d.session_id IS NULL OR EXISTS (SELECT 1 FROM auth_sessions s
		    WHERE s.id = d.session_id AND s.revoked_at IS NULL AND s.expires_at > now()))
		ORDER BY d.created_at, d.id`, workspaceID, event)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Device
	for rows.Next() {
		var d Device
		if err := rows.Scan(&d.ID, &d.UserID, &d.Platform, &d.Token, &d.Origin, &d.Events, &d.ShowDetails); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}
