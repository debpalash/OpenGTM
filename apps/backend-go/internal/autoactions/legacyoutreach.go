package autoactions

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/emailnorm"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/outreachsend"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/outreachstore"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/queue"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/rowtmpl"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/tenancy"
)

// The legacy outreach actions (D5, behind GO_EXECUTOR_LEGACY_OUTREACH_ACTIONS).
// Neither action sends mail. sequencer enrols the lead; send_email only enqueues
// a `send` job, so SMTP I/O, the suppression re-check, the consent footer, the
// SMTP credential rules, HTML escaping and the at-most-once in_flight marker all
// stay in the existing outreachsend handler. This file never dials SMTP.

func truncErr(err error) string { return truncRunes(err.Error(), 200) }

// leadEmail is normalize_email(lead_data.get("email", "")).
func leadEmail(lead map[string]any) string {
	v, ok := lead["email"]
	if !ok || v == nil {
		return ""
	}
	return emailnorm.Normalize(rowtmpl.PyStr(v))
}

// legacySequencer is _act_sequencer: enrol the row's lead in a sequence of this
// workspace (idempotent). A suppressed address is skipped before any write.
func legacySequencer(ctx context.Context, d Deps, ws string, cfg map[string]any, leadID *int64, lead map[string]any) Result {
	seq := strings.TrimSpace(str0(cfg["sequence_id"]))
	if seq == "" {
		r := failed("sequence_id not configured")
		r.SkipReason = "not_connected"
		return r
	}
	email := leadEmail(lead)
	if email == "" {
		return Result{Status: "skipped", SkipReason: "no_email", Summary: "lead has no email"}
	}
	if leadID == nil {
		return failed(errNoLeadID)
	}
	if d.Pool == nil {
		return failed("outreach store not configured")
	}
	var res Result
	err := tenancy.InWorkspace(ctx, d.Pool, ws, func(tx pgx.Tx) error {
		ok, err := outreachstore.SequenceExists(ctx, tx, ws, seq)
		if err != nil {
			return err
		}
		if !ok {
			res = failed("sequence not found in workspace")
			res.SkipReason = "not_connected"
			return nil
		}
		sup, err := outreachstore.IsSuppressed(ctx, tx, ws, email)
		if err != nil {
			return err
		}
		if sup {
			res = Result{Status: "skipped", SkipReason: "suppressed", Summary: "suppressed"}
			return nil
		}
		_, created, err := outreachstore.Enroll(ctx, tx, ws, seq, int(*leadID), email,
			"trigger:"+str0(cfg["_trigger_id"]), now(d))
		if err != nil {
			return err
		}
		if !created {
			if _, stored, found, err := existingEnrollment(ctx, tx, ws, seq, *leadID); err != nil {
				return err
			} else if found && stored != email {
				res = failed(errEnrollmentEmail)
				return nil
			}
		}
		res = Result{Status: "success", Summary: "already enrolled"}
		if created {
			res.Summary = "enrolled"
		}
		return nil
	})
	if err != nil {
		return failed(truncErr(err))
	}
	return res
}

// sendJob is the `send` job payload with Python's key order; the enrollment and
// lead ids are null (not 0) when unknown, which the send handler tells apart.
type sendJob struct {
	WorkspaceID    string         `json:"workspace_id"`
	SequenceID     *string        `json:"sequence_id"`
	EnrollmentID   *int           `json:"enrollment_id"`
	LeadID         *int64         `json:"lead_id"`
	StepNumber     int            `json:"step_number"`
	ToEmail        string         `json:"to_email"`
	Subject        any            `json:"subject"`
	BodyHTML       any            `json:"body_html"`
	Variables      map[string]any `json:"variables"`
	IdempotencyKey string         `json:"idempotency_key"`
}

// legacySendEmail is _act_send_email: enqueue a `send` job (never sends). The
// per-step key (seq:...) makes the ticker and this action collapse to one send.
// Unlike Python, a suppressed address is skipped here instead of being enrolled
// and queued for the handler to refuse (the handler still re-checks).
func legacySendEmail(ctx context.Context, d Deps, ws string, cfg map[string]any, leadID *int64, lead map[string]any, idem string) Result {
	email := leadEmail(lead)
	if email == "" {
		return Result{Status: "skipped", SkipReason: "no_email", Summary: "lead has no email"}
	}
	var seqID *string
	if s := strings.TrimSpace(str0(cfg["sequence_id"])); s != "" {
		seqID = &s
	}
	step, err := pyIntCfg(cfg["step_number"])
	if err != nil {
		return failed(truncErr(err))
	}
	if seqID != nil && leadID == nil {
		return failed(errNoLeadID)
	}
	if d.Pool == nil {
		return failed("outreach store not configured")
	}
	var res Result
	err = tenancy.InWorkspace(ctx, d.Pool, ws, func(tx pgx.Tx) error {
		var err error
		res, err = QueueSend(ctx, tx, ws, SendRequest{Email: email, SequenceID: seqID, LeadID: leadID, StepNumber: step,
			Subject: cfgOr(cfg, "subject"), BodyHTML: cfgOr(cfg, "body_html"), Variables: lead, IdempotencyKey: scopeKey(ws, idem)})
		return err
	})
	if err != nil {
		return failed(truncErr(err))
	}
	return res
}

// SendRequest is one send_email enqueue (the automations action and the MCP
// send_email tool share QueueSend). Email is already normalized. IdempotencyKey
// is the final key, workspace-scoped by the caller (see scopeKey); empty means
// the ad-hoc default trig:<ws>:adhoc:<lead>:<step>.
type SendRequest struct {
	Email          string
	SequenceID     *string
	LeadID         *int64
	StepNumber     int
	Subject        any
	BodyHTML       any
	Variables      map[string]any
	IdempotencyKey string
}

// scopeKey makes an action's idempotency key unique to the workspace. Engine
// keys (trig:<ws>:...) already are and pass through; any other key is
// namespaced, since send keys are global (jobs.fire_key) and a key from
// another tenant must neither block a send nor reveal that it exists.
func scopeKey(ws, key string) string {
	if key == "" || strings.HasPrefix(key, "trig:"+ws+":") {
		return key
	}
	return "act:" + ws + ":" + key
}

// QueueSend is _act_send_email inside the caller's workspace transaction (never
// sends): a suppressed address is skipped before any write; a sequence send
// enrolls the lead and is keyed per (enrollment, step) so the ticker and this
// call collapse to one send; a send already pending (in this workspace) or
// recorded under the key is not queued again. Errors are database errors and
// should roll the caller's transaction back.
func QueueSend(ctx context.Context, tx pgx.Tx, ws string, r SendRequest) (Result, error) {
	sup, err := outreachstore.IsSuppressed(ctx, tx, ws, r.Email)
	if err != nil {
		return Result{}, err
	}
	if sup {
		return Result{Status: "skipped", SkipReason: "suppressed", Summary: "suppressed"}, nil
	}
	job := sendJob{WorkspaceID: ws, SequenceID: r.SequenceID, LeadID: r.LeadID, StepNumber: r.StepNumber, ToEmail: r.Email,
		Subject: r.Subject, BodyHTML: r.BodyHTML, Variables: r.Variables}
	key := r.IdempotencyKey
	if key == "" {
		key = fmt.Sprintf("trig:%s:adhoc:%s:%d", ws, adhocWho(r.LeadID, r.Email), r.StepNumber)
	}
	if r.SequenceID != nil {
		seq := *r.SequenceID
		if r.LeadID == nil {
			return failed(errNoLeadID), nil
		}
		ok, err := outreachstore.SequenceExists(ctx, tx, ws, seq)
		if err != nil {
			return Result{}, err
		}
		if !ok || *r.LeadID < 1 || *r.LeadID > 1<<31-1 {
			res := failed("sequence not found in workspace")
			res.SkipReason = "not_connected"
			return res, nil
		}
		eid, created, err := outreachstore.Enroll(ctx, tx, ws, seq, int(*r.LeadID), r.Email, "trigger_send", time.Time{})
		if err != nil {
			return Result{}, err
		}
		if !created {
			id, stored, found, err := existingEnrollment(ctx, tx, ws, seq, *r.LeadID)
			if err != nil {
				return Result{}, err
			}
			if found && stored != r.Email {
				return failed(errEnrollmentEmail), nil
			}
			eid = 0
			if found {
				eid = id
			}
		}
		if eid != 0 {
			job.EnrollmentID = &eid
			key = outreachsend.SequenceStepIdem(ws, seq, eid, r.StepNumber)
		}
	}
	job.IdempotencyKey = key
	queued, held, err := enqueueIfAbsent(ctx, tx, ws, job)
	if err != nil {
		return Result{}, err
	}
	if held != nil {
		return heldResult(*held), nil
	}
	if queued {
		return Result{Status: "success", Summary: "send enqueued"}, nil
	}
	return Result{Status: "success", Summary: "already queued/sent"}, nil
}

// Refusals that keep one recipient's data from reaching another (review wave2a M4).
const (
	errNoLeadID        = "trigger row has no lead id; sequence enrollment and sends need a lead"
	errEnrollmentEmail = "existing enrollment for this lead has a different email; not reusing it"
)

// existingEnrollment is the enrollment of (sequence, lead) and its stored (normalized) address.
func existingEnrollment(ctx context.Context, tx pgx.Tx, ws, seq string, leadID int64) (id int, email string, found bool, err error) {
	err = tx.QueryRow(ctx, `SELECT id, to_email_snapshot FROM outreach_enrollments
	  WHERE workspace_id=$1 AND sequence_id=$2 AND lead_id=$3`, ws, seq, int32(leadID)).Scan(&id, &email)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, "", false, nil
	}
	if err != nil {
		return 0, "", false, err
	}
	return id, emailnorm.Normalize(email), true, nil
}

// enqueueIfAbsent is _enqueue_if_absent (outreachsend.EnqueueSend with a payload
// that can carry null ids).
func enqueueIfAbsent(ctx context.Context, tx pgx.Tx, ws string, job sendJob) (bool, *outreachsend.Decision, error) {
	var pending bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM jobs WHERE type='send' AND status IN ('pending','processing')
	   AND workspace_id = $2 AND payload->>'idempotency_key' = $1)`, job.IdempotencyKey, ws).Scan(&pending); err != nil {
		return false, nil, err
	}
	if pending {
		return false, nil, nil
	}
	existing, err := outreachstore.GetSendByIdem(ctx, tx, ws, job.IdempotencyKey)
	if err != nil {
		return false, nil, err
	}
	if existing != nil {
		return false, nil, nil
	}
	// The gates (jurisdiction, human approval): nothing is enqueued without an approved row.
	cand := outreachsend.Candidate{Key: job.IdempotencyKey, ToEmail: job.ToEmail, StepNumber: job.StepNumber,
		Subject: strOrEmpty(job.Subject), BodyHTML: strOrEmpty(job.BodyHTML), Variables: job.Variables}
	if job.SequenceID != nil {
		cand.SequenceID = *job.SequenceID
	}
	if job.EnrollmentID != nil {
		v := *job.EnrollmentID
		cand.EnrollmentID = &v
	}
	if job.LeadID != nil {
		v := int(*job.LeadID)
		cand.LeadID = &v
	}
	dec, err := outreachsend.Admit(ctx, tx, ws, cand, job)
	if err != nil {
		return false, nil, err
	}
	if !dec.Allow {
		return false, &dec, nil
	}
	_, created, err := queue.EnqueueOnce(ctx, tx, "send", ws, job, job.IdempotencyKey, "go")
	return created, nil, err
}

// heldResult is the answer for a send the gates stopped: nothing was enqueued, and a
// pending approval or a jurisdiction block says why.
func heldResult(d outreachsend.Decision) Result {
	reason := "approval_pending"
	switch d.Status {
	case outreachsend.ApprovalBlocked:
		reason = "jurisdiction_blocked"
	case outreachsend.ApprovalRejected:
		reason = "approval_rejected"
	}
	return Result{Status: "skipped", SkipReason: reason, Summary: d.Reason}
}

// strOrEmpty renders a payload field that is a string or nil.
func strOrEmpty(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func now(d Deps) time.Time {
	if d.Now != nil {
		return d.Now()
	}
	return time.Now().UTC()
}

// adhocWho keys a standalone send without an engine key. Python used the literal
// lead id (None for every lead-less row, which collapsed distinct recipients into
// one send); the address stands in when there is no lead id.
func adhocWho(id *int64, email string) string {
	if id != nil {
		return strconv.FormatInt(*id, 10)
	}
	return "e:" + email
}

func str0(v any) string {
	if v == nil {
		return ""
	}
	return rowtmpl.PyStr(v)
}

// cfgOr is cfg.get(k, ""): the value as configured, "" when absent.
func cfgOr(cfg map[string]any, k string) any {
	if v, ok := cfg[k]; ok {
		return v
	}
	return ""
}

// pyIntCfg is int(cfg.get("step_number", 0) or 0).
func pyIntCfg(v any) (int, error) {
	switch x := v.(type) {
	case nil:
		return 0, nil
	case bool:
		if x {
			return 1, nil
		}
		return 0, nil
	case int:
		return x, nil
	case int64:
		return int(x), nil
	case float64:
		return int(x), nil
	case json.Number:
		if i, err := x.Int64(); err == nil {
			return int(i), nil
		}
		f, err := x.Float64()
		return int(f), err
	case string:
		s := strings.TrimSpace(x)
		if s == "" {
			return 0, fmt.Errorf("invalid literal for int() with base 10: %q", x)
		}
		i, err := strconv.Atoi(s)
		if err != nil {
			return 0, fmt.Errorf("invalid literal for int() with base 10: %q", x)
		}
		return i, nil
	}
	return 0, fmt.Errorf("int() argument must be a string or a number, not %T", v)
}
