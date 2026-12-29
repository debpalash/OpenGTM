//go:build integration

package outreachsend

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"
)

// The worker re-checks the gates whoever enqueued the job: a send job with no approval sends nothing.
func TestUnapprovedJobSendsNothing(t *testing.T) {
	e := newEnv(t, uniqWS(t))
	e.seedBasic(t)
	if err := e.h.Handle(context.Background(), e.payload(nil)); err != nil {
		t.Fatal(err)
	}
	if e.mail.n() != 0 || e.send(t, e.idem(1, 0)) != nil {
		t.Fatalf("an unapproved job must send nothing: calls=%d", e.mail.n())
	}
	var n int
	var status string
	e.tx(t, func(tx pgx.Tx) {
		if err := tx.QueryRow(context.Background(), `SELECT count(*), coalesce(max(status),'') FROM send_approvals WHERE workspace_id=$1`, e.ws).Scan(&n, &status); err != nil {
			t.Fatal(err)
		}
	})
	if n != 1 || status != "pending" {
		t.Fatalf("expected one pending approval, got %d %q", n, status)
	}
	if en := e.enr(t, 1); en.Status != "pending" {
		t.Fatalf("enrolment must stay due: %q", en.Status)
	}
}

// Germany and Austria are a hard stop in the worker too, even with an approval row marked approved.
func TestJurisdictionBlockedJobNeverSends(t *testing.T) {
	e := newEnv(t, uniqWS(t))
	e.seedBasic(t)
	e.exec(t, `UPDATE outreach_enrollments SET to_email_snapshot='jan@firma.de' WHERE workspace_id=$1`, e.ws)
	cl := e.payload(map[string]any{"to_email": "jan@firma.de"})
	// a human-looking approval, forged straight into the table
	e.exec(t, `INSERT INTO send_approvals (workspace_id, idempotency_key, to_email, kind, status, approval_method, decided_by_user_id, decided_at)
	  VALUES ($1,$2,'jan@firma.de','cold','approved','human',1,now())`, e.ws, e.idem(1, 0))
	if err := e.h.Handle(context.Background(), cl); err != nil {
		t.Fatal(err)
	}
	if e.mail.n() != 0 {
		t.Fatalf("mail was sent to a German address: %d", e.mail.n())
	}
	if s := e.send(t, e.idem(1, 0)); s == nil || s.Status != "skipped" || s.SkipReason != "jurisdiction_blocked" {
		t.Fatalf("send row: %+v", s)
	}
	if en := e.enr(t, 1); en.Status != "blocked" {
		t.Fatalf("enrolment status %q", en.Status)
	}
}
