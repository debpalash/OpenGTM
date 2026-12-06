package outreachstore

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/emailnorm"
)

// OOODefer is how far an out-of-office reply pushes a contact's next step back
// (a sensible default: most auto-replies cover days, not weeks). The sequence
// is never stopped by an auto-reply.
const OOODefer = 3 * 24 * time.Hour

const oooDeferDays = 3

// ReplyApply is one classified inbound reply matched to one of our sends.
type ReplyApply struct {
	WorkspaceID  string
	SendID       int32
	EnrollmentID *int
	LeadID       *int
	ToEmail      string // the address we sent to
	FromEmail    string // the reply's From, "" when unknown
	Class        string // replyclass class
	Source       string
}

// ApplyReply applies the effects of a reply. Call it in the SAME transaction as
// the inbound ledger insert and only when that row is new, so a re-fetch never
// applies it twice; every statement is also idempotent on its own.
//
//   - out_of_office: the send is not marked replied; the contact's pending
//     steps are deferred by OOODefer (never moved earlier).
//   - any other class: the send gets replied_at (once) and every pending or
//     scheduled enrollment of the same contact (this enrollment, this lead or
//     the same address) stops with status "replied".
//   - unsubscribe: additionally the recipient and the replying address are
//     added to the workspace suppression list, locked like an opt-out link.
func ApplyReply(ctx context.Context, tx pgx.Tx, a ReplyApply) error {
	if a.Class == "out_of_office" {
		_, err := tx.Exec(ctx, `UPDATE outreach_enrollments SET next_send_at = GREATEST(COALESCE(next_send_at, now()), now() + $5::int * interval '1 day')
			WHERE workspace_id = $1 AND status IN ('pending','scheduled') AND `+replyWho, scopeArgs(a, oooDeferDays)...)
		if err != nil {
			return fmt.Errorf("outreachstore: defer enrollments: %w", err)
		}
		return nil
	}
	if _, err := tx.Exec(ctx, `UPDATE outreach_sends SET replied_at = COALESCE(replied_at, now()),
			status = CASE WHEN status IN ('sent','opened') THEN 'replied' ELSE status END, updated_at = now()
		WHERE workspace_id = $1 AND id = $2`, a.WorkspaceID, a.SendID); err != nil {
		return fmt.Errorf("outreachstore: mark replied: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE outreach_enrollments SET status = 'replied', error = $5
		WHERE workspace_id = $1 AND status IN ('pending','scheduled') AND `+replyWho, scopeArgs(a, "reply:"+a.Class)...); err != nil {
		return fmt.Errorf("outreachstore: stop enrollments: %w", err)
	}
	if a.Class == "unsubscribe" {
		src := orDefault(a.Source, "reply")
		for _, addr := range []string{a.ToEmail, a.FromEmail} {
			if addr == "" {
				continue
			}
			if _, err := AddSuppression(ctx, tx, a.WorkspaceID, addr, "unsubscribe", src, true); err != nil {
				return err
			}
		}
	}
	return nil
}

// replyWho matches the contact: the send's enrollment, its lead, or any
// enrollment snapshot with one of the addresses ($2 enrollment id, $3 lead id, $4 addresses).
const replyWho = `(id = $2 OR lead_id = $3 OR to_email_snapshot = ANY($4::text[]))`

func scopeArgs(a ReplyApply, extra any) []any {
	var enr, lead any = int32(-1), int32(-1)
	if a.EnrollmentID != nil {
		enr = int32(*a.EnrollmentID)
	}
	if a.LeadID != nil {
		lead = int32(*a.LeadID)
	}
	var keys []string
	for _, addr := range []string{a.ToEmail, a.FromEmail} {
		keys = append(keys, emailnorm.MatchKeys(addr)...)
		if n := emailnorm.Normalize(addr); n != "" {
			keys = append(keys, n)
		}
	}
	if keys == nil {
		keys = []string{}
	}
	return []any{a.WorkspaceID, enr, lead, keys, extra}
}
