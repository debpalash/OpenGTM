package outreachsend

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/audit"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/emailnorm"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/jurisdiction"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/outreachstore"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/queue"
)

// This file is the two code gates of the send path (gtm/RULES-OF-ENGAGEMENT.md):
//
//  1. Jurisdiction: Germany and Austria are refused, no override (FORBIDDEN #2).
//  2. Human approval: a send_approvals row must be 'approved' before a send job is
//     enqueued, and again before the worker dials SMTP. Only a follow-up inside an
//     enrolment that already got a sent message may be auto-approved, and only
//     when the workspace turned SEND_AUTO_APPROVE_WARM on (default off). First-touch
//     cold email is never auto-approved.
//
// Both the enqueue paths (EnqueueSend here, autoactions.QueueSend) and the worker
// (Handler.run) call Admit, so a job created behind the gate's back still sends nothing.

// AutoApproveWarmKey is the workspace_settings key of the warm-follow-up switch.
const AutoApproveWarmKey = "SEND_AUTO_APPROVE_WARM"

// Approval statuses and kinds (send_approvals).
const (
	ApprovalPending  = "pending"
	ApprovalApproved = "approved"
	ApprovalRejected = "rejected"
	ApprovalBlocked  = "blocked"

	KindCold = "cold"
	KindWarm = "warm"

	MethodHuman    = "human"
	MethodAutoWarm = "auto_warm"
)

// Candidate is one prospective send, independent of the job payload shape.
type Candidate struct {
	Key          string // the send's idempotency key
	ToEmail      string
	SequenceID   string
	CompanyID    string
	EnrollmentID *int
	LeadID       *int
	StepNumber   int
	Subject      string
	BodyHTML     string
	Variables    map[string]any
}

// Candidate is the gate's view of a send payload.
func (p SendPayload) Candidate() Candidate {
	c := Candidate{Key: p.IdempotencyKey, ToEmail: p.ToEmail, SequenceID: p.SequenceID, CompanyID: p.CompanyID,
		StepNumber: p.StepNumber, Subject: p.Subject, BodyHTML: p.BodyHTML, Variables: p.Variables}
	if p.EnrollmentID != 0 {
		v := p.EnrollmentID
		c.EnrollmentID = &v
	}
	if p.LeadID != 0 {
		v := p.LeadID
		c.LeadID = &v
	}
	return c
}

// Decision is the gate's verdict on one candidate.
type Decision struct {
	Allow        bool
	Status       string // pending, approved, rejected or blocked
	Reason       string // plain-language reason, e.g. "blocked: DE, consent required (UWG §7)"
	ApprovalID   int64
	Jurisdiction jurisdiction.Result
}

// Approval is one send_approvals row.
type Approval struct {
	ID               int64               `json:"id"`
	IdempotencyKey   string              `json:"idempotency_key"`
	SequenceID       string              `json:"sequence_id"`
	EnrollmentID     *int                `json:"enrollment_id"`
	LeadID           *int                `json:"lead_id"`
	StepNumber       *int                `json:"step_number"`
	ToEmail          string              `json:"to_email"`
	Kind             string              `json:"kind"`
	Status           string              `json:"status"`
	ApprovalMethod   string              `json:"approval_method"`
	DecidedByUserID  *int                `json:"decided_by_user_id"`
	DecidedAt        *string             `json:"decided_at"`
	DecisionNote     string              `json:"decision_note"`
	BlockReason      string              `json:"block_reason"`
	Jurisdiction     jurisdiction.Result `json:"jurisdiction"`
	Subject          string              `json:"subject"`
	BodyPreview      string              `json:"body_preview"`
	CreatedAt        string              `json:"created_at"`
	ContentHash      string              `json:"-"`
	Payload          json.RawMessage     `json:"-"`
	jurisdictionJSON []byte
}

const approvalCols = `id, idempotency_key, coalesce(sequence_id,''), enrollment_id, lead_id, step_number, to_email, kind, status,
	coalesce(approval_method,''), decided_by_user_id, to_char(decided_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
	decision_note, block_reason, jurisdiction, payload, content_hash, to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')`

func scanApproval(r pgx.Row) (*Approval, error) {
	var a Approval
	var step, enr, lead, by *int32
	var decidedAt *string
	if err := r.Scan(&a.ID, &a.IdempotencyKey, &a.SequenceID, &enr, &lead, &step, &a.ToEmail, &a.Kind, &a.Status,
		&a.ApprovalMethod, &by, &decidedAt, &a.DecisionNote, &a.BlockReason, &a.jurisdictionJSON, &a.Payload, &a.ContentHash, &a.CreatedAt); err != nil {
		return nil, err
	}
	toInt := func(v *int32) *int {
		if v == nil {
			return nil
		}
		x := int(*v)
		return &x
	}
	a.EnrollmentID, a.LeadID, a.StepNumber, a.DecidedByUserID, a.DecidedAt = toInt(enr), toInt(lead), toInt(step), toInt(by), decidedAt
	_ = json.Unmarshal(a.jurisdictionJSON, &a.Jurisdiction)
	var p struct {
		Subject  string `json:"subject"`
		BodyHTML string `json:"body_html"`
	}
	_ = json.Unmarshal(a.Payload, &p)
	a.Subject, a.BodyPreview = p.Subject, trunc(p.BodyHTML, 500)
	return &a, nil
}

func getApproval(ctx context.Context, tx pgx.Tx, ws, key string, lock bool) (*Approval, error) {
	q := `SELECT ` + approvalCols + ` FROM send_approvals WHERE workspace_id=$1 AND idempotency_key=$2`
	if lock {
		q += ` FOR UPDATE`
	}
	a, err := scanApproval(tx.QueryRow(ctx, q, ws, key))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return a, err
}

// AutoApproveWarm reads the workspace switch; absent or anything but a truthy value is OFF.
func AutoApproveWarm(ctx context.Context, tx pgx.Tx, ws string) (bool, error) {
	var v string
	err := tx.QueryRow(ctx, `SELECT value FROM workspace_settings WHERE workspace_id=$1 AND key=$2`, ws, AutoApproveWarmKey).Scan(&v)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "true", "1", "yes", "on":
		return true, nil
	}
	return false, nil
}

// SetAutoApproveWarm writes the workspace switch.
func SetAutoApproveWarm(ctx context.Context, tx pgx.Tx, ws string, on bool, userID int32) error {
	val := "false"
	if on {
		val = "true"
	}
	if _, err := tx.Exec(ctx, `INSERT INTO workspace_settings (workspace_id, key, value) VALUES ($1,$2,$3)
	  ON CONFLICT (workspace_id, key) DO UPDATE SET value = EXCLUDED.value`, ws, AutoApproveWarmKey, val); err != nil {
		return err
	}
	uid := userID
	return recordGate(ctx, tx, ws, &uid, "admin", "auto_approve_warm_set", "success", 200, map[string]any{"enabled": on})
}

// jurisdictionInput gathers every location signal known for the recipient: the
// lead row, the company entity (accepted field, then observed field) and the
// record variables carried by a person-flow job.
func jurisdictionInput(ctx context.Context, tx pgx.Tx, ws string, c Candidate, to string) (jurisdiction.Input, error) {
	in := jurisdiction.Input{Email: to}
	companyID := c.CompanyID
	if c.LeadID != nil && *c.LeadID > 0 {
		var loc, cid string
		err := tx.QueryRow(ctx, `SELECT concat_ws(', ', nullif(address,''), nullif(city,''), nullif(state,'')), coalesce(company_entity_id,'')
		  FROM leads WHERE workspace_id=$1 AND id=$2`, ws, *c.LeadID).Scan(&loc, &cid)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return in, fmt.Errorf("outreachsend: jurisdiction lead lookup: %w", err)
		}
		in.ExtraLocations = append(in.ExtraLocations, loc)
		if companyID == "" {
			companyID = cid
		}
	}
	if companyID != "" {
		var accepted, observed, city string
		err := tx.QueryRow(ctx, `SELECT coalesce(accepted_fields->>'country',''), coalesce(fields->>'country',''), coalesce(primary_city,'')
		  FROM company_entities WHERE workspace_id=$1 AND id=$2`, ws, companyID).Scan(&accepted, &observed, &city)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return in, fmt.Errorf("outreachsend: jurisdiction company lookup: %w", err)
		}
		in.ExtraCountries = append(in.ExtraCountries, accepted, observed)
		in.ExtraLocations = append(in.ExtraLocations, city)
	}
	for _, k := range []string{"country", "company_country", "hq_country"} {
		if s, ok := c.Variables[k].(string); ok {
			in.ExtraCountries = append(in.ExtraCountries, s)
		}
	}
	for _, k := range []string{"location", "address", "city", "state", "hq_location", "headquarters"} {
		if s, ok := c.Variables[k].(string); ok {
			in.ExtraLocations = append(in.ExtraLocations, s)
		}
	}
	return in, nil
}

// contentHash pins what a human approves: the recipient, the step and the message.
// A sequence send is rendered from the sequence step at send time, so the step
// template (not the job's subject/body) is hashed when one exists.
func contentHash(ctx context.Context, tx pgx.Tx, ws string, c Candidate, to string) (string, error) {
	subject, body := c.Subject, c.BodyHTML
	if c.SequenceID != "" {
		seq, err := outreachstore.GetSequence(ctx, tx, ws, c.SequenceID)
		if err != nil {
			return "", err
		}
		if seq != nil {
			if st := pickStep(parseSteps(seq.Steps), c.StepNumber); st != nil {
				subject, body = st.subject, st.body
			}
		}
	}
	sum := sha256.Sum256([]byte(strings.Join([]string{to, c.SequenceID, strconv.Itoa(c.StepNumber), subject, body}, "\x00")))
	return hex.EncodeToString(sum[:]), nil
}

// isWarm: a follow-up in an enrolment that already has a sent message. Ad-hoc
// sends (no enrolment) and a first step are always cold.
func isWarm(ctx context.Context, tx pgx.Tx, ws string, c Candidate) (bool, error) {
	if c.EnrollmentID == nil {
		return false, nil
	}
	var warm bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM outreach_sends WHERE workspace_id=$1 AND enrollment_id=$2
	  AND status='sent' AND coalesce(step_number,0) < $3)`, ws, int32(*c.EnrollmentID), int32(c.StepNumber)).Scan(&warm)
	return warm, err
}

func payloadJSON(payload any) ([]byte, error) {
	b, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, errors.New("outreachsend: approval payload must be a JSON object")
	}
	delete(m, "fire_key") // the queue appends its own
	return json.Marshal(m)
}

func nullInt(p *int) any {
	if p == nil {
		return nil
	}
	return int32(*p)
}

func domainOf(email string) string {
	if i := strings.LastIndex(email, "@"); i >= 0 {
		return email[i+1:]
	}
	return ""
}

// Admit is the gate. It never enqueues and never sends; it reports whether the
// candidate may be, and records the decision (a new pending request, a block, an
// auto-approval) in send_approvals and the governance audit trail. tx must be
// inside tenancy.InWorkspace. payload is the exact job payload to enqueue once a
// human approves.
func Admit(ctx context.Context, tx pgx.Tx, ws string, c Candidate, payload any) (Decision, error) {
	if c.Key == "" {
		return Decision{}, errors.New("outreachsend: Admit needs an idempotency key")
	}
	to := emailnorm.Normalize(c.ToEmail)
	jin, err := jurisdictionInput(ctx, tx, ws, c, to)
	if err != nil {
		return Decision{}, err
	}
	jr := jurisdiction.Resolve(jin)
	hash, err := contentHash(ctx, tx, ws, c, to)
	if err != nil {
		return Decision{}, err
	}
	pj, err := payloadJSON(payload)
	if err != nil {
		return Decision{}, err
	}
	jj, _ := json.Marshal(jr)
	ex, err := getApproval(ctx, tx, ws, c.Key, true)
	if err != nil {
		return Decision{}, err
	}
	md := func(extra map[string]any) map[string]any {
		m := map[string]any{"idempotency_key": c.Key, "to_domain": domainOf(to), "step_number": c.StepNumber,
			"country": jr.Country, "country_source": jr.Source, "country_unknown": jr.Unknown}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}

	// Jurisdiction: a hard stop with no override. It outranks any approval.
	if jr.Blocked {
		var id int64
		if ex == nil {
			err = tx.QueryRow(ctx, `INSERT INTO send_approvals (workspace_id, idempotency_key, sequence_id, enrollment_id, lead_id, step_number,
			  to_email, kind, status, block_reason, jurisdiction, payload, content_hash)
			  VALUES ($1,$2,nullif($3,''),$4,$5,$6,$7,'cold','blocked',$8,$9,$10,$11) RETURNING id`,
				ws, c.Key, c.SequenceID, nullInt(c.EnrollmentID), nullInt(c.LeadID), int32(c.StepNumber), to, jr.Reason, jj, pj, hash).Scan(&id)
		} else {
			id = ex.ID
			if ex.Status != ApprovalBlocked {
				_, err = tx.Exec(ctx, `UPDATE send_approvals SET status='blocked', block_reason=$2, jurisdiction=$3, decided_by_user_id=NULL,
				  decided_at=NULL, approval_method=NULL WHERE id=$1`, id, jr.Reason, jj)
			}
		}
		if err != nil {
			return Decision{}, err
		}
		if ex == nil || ex.Status != ApprovalBlocked {
			if err := recordGate(ctx, tx, ws, nil, "system", "jurisdiction_block", "denied", 403, md(map[string]any{"approval_id": id, "reason": jr.Reason})); err != nil {
				return Decision{}, err
			}
		}
		return Decision{Status: ApprovalBlocked, Reason: jr.Reason, ApprovalID: id, Jurisdiction: jr}, nil
	}

	if ex != nil {
		changed := ex.ToEmail != to || (ex.ContentHash != "" && ex.ContentHash != hash)
		switch {
		case ex.Status == ApprovalBlocked: // the location data was corrected: ask a human like a new request
			if _, err := tx.Exec(ctx, `UPDATE send_approvals SET status='pending', block_reason='', jurisdiction=$2, payload=$3, content_hash=$4,
			  to_email=$5 WHERE id=$1`, ex.ID, jj, pj, hash, to); err != nil {
				return Decision{}, err
			}
			if err := recordGate(ctx, tx, ws, nil, "system", "approval_requested", "success", 200, md(map[string]any{"approval_id": ex.ID, "reason": "jurisdiction no longer blocks"})); err != nil {
				return Decision{}, err
			}
			return Decision{Status: ApprovalPending, Reason: "awaiting human approval", ApprovalID: ex.ID, Jurisdiction: jr}, nil
		case ex.Status == ApprovalRejected:
			return Decision{Status: ApprovalRejected, Reason: "rejected by a human", ApprovalID: ex.ID, Jurisdiction: jr}, nil
		case ex.Status == ApprovalApproved && !changed:
			return Decision{Allow: true, Status: ApprovalApproved, ApprovalID: ex.ID, Jurisdiction: jr}, nil
		case ex.Status == ApprovalPending && !changed:
			return Decision{Status: ApprovalPending, Reason: "awaiting human approval", ApprovalID: ex.ID, Jurisdiction: jr}, nil
		}
		// pending or approved but the recipient or message changed: the approval no longer
		// covers what would be sent. Back to pending, with the new content for the reviewer.
		if _, err := tx.Exec(ctx, `UPDATE send_approvals SET status='pending', approval_method=NULL, decided_by_user_id=NULL, decided_at=NULL,
		  decision_note='', to_email=$2, payload=$3, content_hash=$4, jurisdiction=$5 WHERE id=$1`, ex.ID, to, pj, hash, jj); err != nil {
			return Decision{}, err
		}
		if err := recordGate(ctx, tx, ws, nil, "system", "approval_invalidated", "denied", 409, md(map[string]any{"approval_id": ex.ID, "previous_status": ex.Status})); err != nil {
			return Decision{}, err
		}
		return Decision{Status: ApprovalPending, Reason: "message changed after approval: awaiting human approval", ApprovalID: ex.ID, Jurisdiction: jr}, nil
	}

	// A new request. A warm follow-up may be auto-approved when the workspace opted in;
	// first-touch cold email never is.
	kind := KindCold
	if warm, err := isWarm(ctx, tx, ws, c); err != nil {
		return Decision{}, err
	} else if warm {
		kind = KindWarm
	}
	auto := false
	if kind == KindWarm {
		if auto, err = AutoApproveWarm(ctx, tx, ws); err != nil {
			return Decision{}, err
		}
	}
	status, method := ApprovalPending, any(nil)
	if auto {
		status, method = ApprovalApproved, MethodAutoWarm
	}
	var id int64
	var stored string
	err = tx.QueryRow(ctx, `INSERT INTO send_approvals (workspace_id, idempotency_key, sequence_id, enrollment_id, lead_id, step_number,
	  to_email, kind, status, approval_method, decided_at, jurisdiction, payload, content_hash)
	  VALUES ($1,$2,nullif($3,''),$4,$5,$6,$7,$8,$9::varchar,$10,CASE WHEN $9::varchar='approved' THEN now() END,$11,$12,$13)
	  ON CONFLICT (workspace_id, idempotency_key) DO NOTHING RETURNING id, status`,
		ws, c.Key, c.SequenceID, nullInt(c.EnrollmentID), nullInt(c.LeadID), int32(c.StepNumber), to, kind, status, method, jj, pj, hash).Scan(&id, &stored)
	if errors.Is(err, pgx.ErrNoRows) { // a concurrent insert won; report its state
		return Decision{Status: ApprovalPending, Reason: "awaiting human approval", Jurisdiction: jr}, nil
	}
	if err != nil {
		return Decision{}, err
	}
	if auto {
		if err := recordGate(ctx, tx, ws, nil, "system", "auto_approved_warm", "success", 200, md(map[string]any{"approval_id": id, "kind": kind})); err != nil {
			return Decision{}, err
		}
		return Decision{Allow: true, Status: ApprovalApproved, ApprovalID: id, Jurisdiction: jr}, nil
	}
	if err := recordGate(ctx, tx, ws, nil, "system", "approval_requested", "success", 200, md(map[string]any{"approval_id": id, "kind": kind})); err != nil {
		return Decision{}, err
	}
	// The row is the authority: answer with the status the database stored.
	if stored == ApprovalApproved {
		return Decision{Allow: true, Status: ApprovalApproved, ApprovalID: id, Jurisdiction: jr}, nil
	}
	return Decision{Status: ApprovalPending, Reason: "awaiting human approval", ApprovalID: id, Jurisdiction: jr}, nil
}

// RequestEnrollmentApproval creates the pending approval for an enrolment's current
// step (MCP enrolment calls it so a human sees the request at once, rather than
// when the ticker first finds the step due). It enqueues nothing.
func RequestEnrollmentApproval(ctx context.Context, tx pgx.Tx, ws string, enrollmentID int) error {
	enr, err := outreachstore.GetEnrollment(ctx, tx, enrollmentID)
	if err != nil || enr == nil {
		return err
	}
	p, err := dueSendPayload(ctx, tx, ws, enr.SequenceID, *enr)
	if err != nil {
		return err
	}
	_, err = Admit(ctx, tx, ws, p.Candidate(), p)
	return err
}

// Errors returned by Decide.
var (
	ErrApprovalNotFound = errors.New("send approval not found")
	ErrNotPending       = errors.New("send approval is not pending")
	ErrBlocked          = errors.New("send blocked by jurisdiction")
	ErrContentChanged   = errors.New("send changed since it was loaded; review it again")
)

// Decide approves or rejects a pending send for a human user. Approval re-runs the
// jurisdiction check (a block always wins) and re-checks the content hash, then
// enqueues the stored job. A stale or blocked approval is refused and the row updated
// so the reviewer sees the current state.
func Decide(ctx context.Context, tx pgx.Tx, ws string, id int64, userID int32, role string, approve bool, note string) (*Approval, error) {
	row, err := scanApproval(tx.QueryRow(ctx, `SELECT `+approvalCols+` FROM send_approvals WHERE workspace_id=$1 AND id=$2 FOR UPDATE`, ws, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrApprovalNotFound
	}
	if err != nil {
		return nil, err
	}
	if row.Status != ApprovalPending {
		return row, ErrNotPending
	}
	uid := userID
	note = trunc(note, 500)
	if !approve {
		if _, err := tx.Exec(ctx, `UPDATE send_approvals SET status='rejected', approval_method='human', decided_by_user_id=$2, decided_at=now(), decision_note=$3
		  WHERE id=$1`, id, userID, note); err != nil {
			return nil, err
		}
		if row.EnrollmentID != nil {
			if err := outreachstore.AdvanceEnrollment(ctx, tx, *row.EnrollmentID, outreachstore.Advance{Status: "rejected", Error: "send rejected by a human"}); err != nil {
				return nil, err
			}
		}
		if err := recordGate(ctx, tx, ws, &uid, role, "approval_rejected", "success", 200, map[string]any{"approval_id": id, "idempotency_key": row.IdempotencyKey, "to_domain": domainOf(row.ToEmail)}); err != nil {
			return nil, err
		}
		return getApprovalByID(ctx, tx, ws, id)
	}

	// Re-evaluate against current data using the stored payload.
	cand, err := row.candidate()
	if err != nil {
		return nil, err
	}
	dec, err := Admit(ctx, tx, ws, cand, json.RawMessage(row.Payload))
	if err != nil {
		return nil, err
	}
	cur, err := getApprovalByID(ctx, tx, ws, id)
	if err != nil {
		return nil, err
	}
	if dec.Status == ApprovalBlocked {
		return cur, ErrBlocked // Admit wrote the block and its audit event
	}
	if cur.ContentHash != row.ContentHash || cur.ToEmail != row.ToEmail {
		return cur, ErrContentChanged // the message changed since the reviewer loaded it: review again
	}
	if _, err := tx.Exec(ctx, `UPDATE send_approvals SET status='approved', approval_method='human', decided_by_user_id=$2, decided_at=now(), decision_note=$3
	  WHERE id=$1 AND status='pending'`, id, userID, note); err != nil {
		return nil, err
	}
	if cur, err = getApprovalByID(ctx, tx, ws, id); err != nil {
		return nil, err
	}
	if err := recordGate(ctx, tx, ws, &uid, role, "approval_approved", "success", 200, map[string]any{"approval_id": id, "idempotency_key": row.IdempotencyKey, "kind": row.Kind, "to_domain": domainOf(row.ToEmail)}); err != nil {
		return nil, err
	}
	if _, _, err := queue.EnqueueOnce(ctx, tx, "send", ws, json.RawMessage(cur.Payload), cur.IdempotencyKey, "go"); err != nil {
		return nil, fmt.Errorf("outreachsend: enqueue approved send: %w", err)
	}
	return cur, nil
}

func getApprovalByID(ctx context.Context, tx pgx.Tx, ws string, id int64) (*Approval, error) {
	return scanApproval(tx.QueryRow(ctx, `SELECT `+approvalCols+` FROM send_approvals WHERE workspace_id=$1 AND id=$2`, ws, id))
}

// candidate rebuilds the gate's view of a stored request from its columns and payload.
func (a *Approval) candidate() (Candidate, error) {
	var p struct {
		Subject   string         `json:"subject"`
		BodyHTML  string         `json:"body_html"`
		CompanyID string         `json:"company_id"`
		Variables map[string]any `json:"variables"`
	}
	if err := json.Unmarshal(a.Payload, &p); err != nil {
		return Candidate{}, err
	}
	c := Candidate{Key: a.IdempotencyKey, ToEmail: a.ToEmail, SequenceID: a.SequenceID, CompanyID: p.CompanyID,
		EnrollmentID: a.EnrollmentID, LeadID: a.LeadID, Subject: p.Subject, BodyHTML: p.BodyHTML, Variables: p.Variables}
	if a.StepNumber != nil {
		c.StepNumber = *a.StepNumber
	}
	return c, nil
}

// ListApprovals returns a workspace's approvals, newest first. status "" lists all.
func ListApprovals(ctx context.Context, tx pgx.Tx, ws, status string, limit int) ([]Approval, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	rows, err := tx.Query(ctx, `SELECT `+approvalCols+` FROM send_approvals WHERE workspace_id=$1 AND ($2='' OR status=$2)
	  ORDER BY id DESC LIMIT $3`, ws, status, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Approval{}
	for rows.Next() {
		a, err := scanApproval(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *a)
	}
	return out, rows.Err()
}

// recordGate writes one governance audit event for a gate decision, in the caller's
// transaction (so the decision and its audit commit or roll back together).
func recordGate(ctx context.Context, tx pgx.Tx, ws string, actor *int32, role, action, outcome string, status int, md map[string]any) error {
	b, err := json.Marshal(audit.SafeMetadata(md, 0))
	if err != nil {
		b = []byte("{}")
	}
	var uid any
	if actor != nil {
		uid = *actor
	}
	_, err = tx.Exec(ctx, `INSERT INTO governance_audit_events (id, workspace_id, actor_user_id, actor_role, method, route, resource_path,
	  response_status, outcome, request_id, metadata_json) VALUES ($1,$2,$3,$4,'SEND_GATE',$5,'/api/outreach/send-approvals',$6,$7,'',$8)`,
		uuid.NewString(), ws, uid, role, "send_gate/"+action, status, outcome, b)
	return err
}
