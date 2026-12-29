//go:build integration

package outreachsend_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/outreachsend"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/outreachstore"
)

// unapproved enrols without approving (enqEnv.enroll approves for the enqueue tests).
func (e *enqEnv) enrollOnly(seq string, lead int, email string) int {
	e.t.Helper()
	var id int
	e.in(enqWS, func(tx pgx.Tx) {
		var err error
		id, _, err = outreachstore.Enroll(e.ctx, tx, enqWS, seq, lead, email, "web form", time.Time{})
		if err != nil {
			e.t.Fatal(err)
		}
		if err := outreachstore.RescheduleEnrollment(e.ctx, tx, id, time.Now().Add(-time.Hour)); err != nil {
			e.t.Fatal(err)
		}
	})
	return id
}

func (e *enqEnv) approvals(status string) []outreachsend.Approval {
	e.t.Helper()
	var out []outreachsend.Approval
	e.in(enqWS, func(tx pgx.Tx) {
		var err error
		if out, err = outreachsend.ListApprovals(e.ctx, tx, enqWS, status, 50); err != nil {
			e.t.Fatal(err)
		}
	})
	return out
}

func (e *enqEnv) auditActions() []string {
	e.t.Helper()
	var out []string
	e.in(enqWS, func(tx pgx.Tx) {
		rows, err := tx.Query(e.ctx, `SELECT route FROM governance_audit_events WHERE workspace_id=$1 AND method='SEND_GATE' ORDER BY created_at, id`, enqWS)
		if err != nil {
			e.t.Fatal(err)
		}
		defer rows.Close()
		for rows.Next() {
			var r string
			if err := rows.Scan(&r); err != nil {
				e.t.Fatal(err)
			}
			out = append(out, strings.TrimPrefix(r, "send_gate/"))
		}
	})
	return out
}

func (e *enqEnv) decide(id int64, approve bool) (*outreachsend.Approval, error) {
	e.t.Helper()
	var a *outreachsend.Approval
	var derr error
	e.in(enqWS, func(tx pgx.Tx) {
		a, derr = outreachsend.Decide(e.ctx, tx, enqWS, id, 42, "admin", approve, "looks fine")
	})
	return a, derr
}

func TestColdSendWaitsForHumanApproval(t *testing.T) {
	e := enqSetup(t)
	seq := e.seq("active")
	enr := e.enrollOnly(seq, 7, "ann@example.com")

	if n := e.enqueue(seq, 10, "go"); n != 0 {
		t.Fatalf("a cold send was enqueued without approval: %d", n)
	}
	if len(e.jobs()) != 0 {
		t.Fatal("a send job exists without approval")
	}
	pend := e.approvals("pending")
	if len(pend) != 1 || pend[0].Kind != outreachsend.KindCold || pend[0].ToEmail != "ann@example.com" || *pend[0].EnrollmentID != enr {
		t.Fatalf("pending approvals: %+v", pend)
	}
	if !pend[0].Jurisdiction.Unknown {
		t.Fatalf("a .com recipient with no location should be flagged as unknown: %+v", pend[0].Jurisdiction)
	}
	// the tick finding the step again does not duplicate the request
	e.enqueue(seq, 10, "go")
	if got := len(e.approvals("")); got != 1 {
		t.Fatalf("approvals after second tick: %d", got)
	}

	a, err := e.decide(pend[0].ID, true)
	if err != nil {
		t.Fatal(err)
	}
	if a.Status != "approved" || a.DecidedByUserID == nil || *a.DecidedByUserID != 42 || a.DecidedAt == nil || a.ApprovalMethod != "human" {
		t.Fatalf("approved row: %+v", a)
	}
	js := e.jobs()
	if len(js) != 1 || js[0]["to_email"] != "ann@example.com" || js[0]["idempotency_key"] != pend[0].IdempotencyKey {
		t.Fatalf("approval must enqueue exactly the stored send: %v", js)
	}
	if _, err := e.decide(pend[0].ID, false); !errors.Is(err, outreachsend.ErrNotPending) {
		t.Fatalf("deciding twice: %v", err)
	}
	if got := strings.Join(e.auditActions(), ","); got != "approval_requested,approval_approved" {
		t.Fatalf("audit trail: %s", got)
	}
}

func TestRejectedSendNeverEnqueues(t *testing.T) {
	e := enqSetup(t)
	seq := e.seq("active")
	enr := e.enrollOnly(seq, 7, "ann@example.com")
	e.enqueue(seq, 10, "go")
	id := e.approvals("pending")[0].ID
	if _, err := e.decide(id, false); err != nil {
		t.Fatal(err)
	}
	e.enqueue(seq, 10, "go")
	if len(e.jobs()) != 0 {
		t.Fatal("a rejected send was enqueued")
	}
	e.in(enqWS, func(tx pgx.Tx) {
		en, _ := outreachstore.GetEnrollment(e.ctx, tx, enr)
		if en.Status != "rejected" {
			t.Fatalf("enrolment status %q", en.Status)
		}
	})
	if got := strings.Join(e.auditActions(), ","); got != "approval_requested,approval_rejected" {
		t.Fatalf("audit trail: %s", got)
	}
}

func TestGermanyAndAustriaAreBlockedWithNoOverride(t *testing.T) {
	for _, c := range []struct{ email, country string }{{"jan@firma.de", "DE"}, {"anna@firma.at", "AT"}} {
		t.Run(c.country, func(t *testing.T) {
			e := enqSetup(t)
			seq := e.seq("active")
			e.enrollOnly(seq, 7, c.email)
			if n := e.enqueue(seq, 10, "go"); n != 0 {
				t.Fatalf("enqueued %d", n)
			}
			bl := e.approvals("blocked")
			if len(bl) != 1 || bl[0].Jurisdiction.Country != c.country || !strings.HasPrefix(bl[0].BlockReason, "blocked: "+c.country+", consent required") {
				t.Fatalf("blocked approvals: %+v", bl)
			}
			// a human cannot approve it
			if _, err := e.decide(bl[0].ID, true); !errors.Is(err, outreachsend.ErrNotPending) {
				t.Fatalf("approving a blocked send: %v", err)
			}
			// and not even forcing the row to pending gets it out: the check re-runs
			e.in(enqWS, func(tx pgx.Tx) {
				if _, err := tx.Exec(e.ctx, `UPDATE send_approvals SET status='pending', block_reason=''`); err != nil {
					t.Fatal(err)
				}
			})
			if _, err := e.decide(bl[0].ID, true); !errors.Is(err, outreachsend.ErrBlocked) {
				t.Fatalf("approving after reset: %v", err)
			}
			if len(e.jobs()) != 0 {
				t.Fatal("a blocked send was enqueued")
			}
			if got := e.auditActions(); len(got) == 0 || got[0] != "jurisdiction_block" {
				t.Fatalf("audit trail: %v", got)
			}
		})
	}
}

// Location signals other than the TLD block too: a .com address at a company in Germany.
func TestJurisdictionReadsCompanyAndVariables(t *testing.T) {
	e := enqSetup(t)
	e.in(enqWS, func(tx pgx.Tx) {
		for i, v := range []map[string]any{{"country": "Germany"}, {"location": "Wien, Österreich"}, {"city": "Berlin", "address": "Hauptstr. 1, Deutschland"}} {
			p := outreachsend.SendPayload{WorkspaceID: enqWS, SequenceID: "s", StepNumber: 0, ToEmail: "x@example.com", IdempotencyKey: "k-" + string(rune('a'+i)), Variables: v}
			d, err := outreachsend.Admit(e.ctx, tx, enqWS, p.Candidate(), p)
			if err != nil {
				t.Fatal(err)
			}
			if d.Allow || d.Status != "blocked" {
				t.Fatalf("%v: %+v", v, d)
			}
		}
		p := outreachsend.SendPayload{WorkspaceID: enqWS, SequenceID: "s", ToEmail: "x@example.fr", IdempotencyKey: "k-ok", Variables: map[string]any{"country": "France"}}
		d, err := outreachsend.Admit(e.ctx, tx, enqWS, p.Candidate(), p)
		if err != nil || d.Status != "pending" || d.Jurisdiction.Country != "FR" {
			t.Fatalf("allowed country: %+v %v", d, err)
		}
	})
}

func TestWarmFollowUpAutoApprovalIsOffByDefaultAndNeverForFirstTouch(t *testing.T) {
	e := enqSetup(t)
	if _, err := e.pool.Exec(e.ctx, `INSERT INTO workspaces (id, name, slug) VALUES ($1::varchar, $1::text, $1::text) ON CONFLICT DO NOTHING`, enqWS); err != nil {
		t.Fatal(err)
	}
	seq := e.seq("active")
	enr := e.enrollOnly(seq, 7, "ann@example.com")
	// the first message went out already
	e.in(enqWS, func(tx pgx.Tx) {
		if _, err := tx.Exec(e.ctx, `INSERT INTO outreach_sends (workspace_id, sequence_id, enrollment_id, lead_id, step_number, to_email, subject, status, idempotency_key)
		  VALUES ($1,$2,$3,7,0,'ann@example.com','Hi','sent',$4)`, enqWS, seq, int32(enr), outreachsend.SequenceStepIdem(enqWS, seq, enr, 0)); err != nil {
			t.Fatal(err)
		}
	})
	followUp := func(key string, step int) outreachsend.Decision {
		var d outreachsend.Decision
		e.in(enqWS, func(tx pgx.Tx) {
			p := outreachsend.SendPayload{WorkspaceID: enqWS, SequenceID: seq, EnrollmentID: enr, LeadID: 7, StepNumber: step, ToEmail: "ann@example.com", IdempotencyKey: key}
			var err error
			if d, err = outreachsend.Admit(e.ctx, tx, enqWS, p.Candidate(), p); err != nil {
				t.Fatal(err)
			}
		})
		return d
	}

	if d := followUp("w-1", 1); d.Allow || d.Status != "pending" {
		t.Fatalf("setting off: a follow-up must wait for a human, got %+v", d)
	}

	e.in(enqWS, func(tx pgx.Tx) {
		if err := outreachsend.SetAutoApproveWarm(e.ctx, tx, enqWS, true, 42); err != nil {
			t.Fatal(err)
		}
	})
	d := followUp("w-2", 1)
	if !d.Allow || d.Status != "approved" {
		t.Fatalf("setting on: a warm follow-up should be auto-approved, got %+v", d)
	}
	var method string
	var by *int32
	e.in(enqWS, func(tx pgx.Tx) {
		if err := tx.QueryRow(e.ctx, `SELECT approval_method, decided_by_user_id FROM send_approvals WHERE idempotency_key='w-2'`).Scan(&method, &by); err != nil {
			t.Fatal(err)
		}
	})
	if method != "auto_warm" || by != nil {
		t.Fatalf("auto approval must be recorded as such: %s %v", method, by)
	}

	// first touch: a different enrolment with nothing sent, and an ad-hoc send, stay pending even with the setting on
	other := e.enrollOnly(seq, 8, "bob@example.com")
	var first, adhoc outreachsend.Decision
	e.in(enqWS, func(tx pgx.Tx) {
		p := outreachsend.SendPayload{WorkspaceID: enqWS, SequenceID: seq, EnrollmentID: other, LeadID: 8, StepNumber: 1, ToEmail: "bob@example.com", IdempotencyKey: "c-1"}
		first, _ = outreachsend.Admit(e.ctx, tx, enqWS, p.Candidate(), p)
		q := outreachsend.SendPayload{WorkspaceID: enqWS, StepNumber: 5, ToEmail: "cy@example.com", IdempotencyKey: "c-2", Subject: "s", BodyHTML: "b"}
		adhoc, _ = outreachsend.Admit(e.ctx, tx, enqWS, q.Candidate(), q)
	})
	if first.Allow || first.Status != "pending" || adhoc.Allow || adhoc.Status != "pending" {
		t.Fatalf("first-touch cold email must never auto-approve: %+v %+v", first, adhoc)
	}
	acts := strings.Join(e.auditActions(), ",")
	if !strings.Contains(acts, "auto_approve_warm_set") || !strings.Contains(acts, "auto_approved_warm") {
		t.Fatalf("audit trail: %s", acts)
	}
}

func TestChangedMessageNeedsReApproval(t *testing.T) {
	e := enqSetup(t)
	send := func(body string) outreachsend.Decision {
		var d outreachsend.Decision
		e.in(enqWS, func(tx pgx.Tx) {
			p := outreachsend.SendPayload{WorkspaceID: enqWS, StepNumber: 0, ToEmail: "ann@example.com", IdempotencyKey: "mcp:k", Subject: "Hello", BodyHTML: body}
			var err error
			if d, err = outreachsend.Admit(e.ctx, tx, enqWS, p.Candidate(), p); err != nil {
				t.Fatal(err)
			}
		})
		return d
	}
	if d := send("<p>one</p>"); d.Allow {
		t.Fatal("cold ad-hoc send allowed without approval")
	}
	if _, err := e.decide(e.approvals("pending")[0].ID, true); err != nil {
		t.Fatal(err)
	}
	if d := send("<p>one</p>"); !d.Allow {
		t.Fatalf("approved message should pass: %+v", d)
	}
	if d := send("<p>something else entirely</p>"); d.Allow || d.Status != "pending" {
		t.Fatalf("a changed body under the same key must need a new approval: %+v", d)
	}
	if !strings.Contains(strings.Join(e.auditActions(), ","), "approval_invalidated") {
		t.Fatal("invalidation was not audited")
	}
}

func TestEnrollmentRequestCreatesPendingApprovalNotAJob(t *testing.T) {
	e := enqSetup(t)
	seq := e.seq("active")
	enr := e.enrollOnly(seq, 7, "ann@example.com")
	e.in(enqWS, func(tx pgx.Tx) {
		if err := outreachsend.RequestEnrollmentApproval(e.ctx, tx, enqWS, enr); err != nil {
			t.Fatal(err)
		}
	})
	if len(e.approvals("pending")) != 1 || len(e.jobs()) != 0 {
		t.Fatalf("approvals=%d jobs=%d", len(e.approvals("pending")), len(e.jobs()))
	}
	raw, _ := json.Marshal(e.approvals("pending")[0])
	if !strings.Contains(string(raw), `"status":"pending"`) {
		t.Fatalf("api shape: %s", raw)
	}
}
