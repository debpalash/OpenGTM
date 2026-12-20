package outreachstore

import (
	"context"
	"errors"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/emailnorm"
	"github.com/jackc/pgx/v5"
	"strings"
	"time"
)

var ErrPersonSuppressed = errors.New("suppressed")
var ErrInvalidEmail = errors.New("invalid_email")
var ErrUnverifiedEmail = errors.New("verification_needed")

// PersonEnrollment describes the current recipient snapshot. Preview takes no
// locks or writes. An enrollment takes the lock and checks again at commit.
type PersonEnrollment struct {
	Email     string
	CompanyID *string
	Existing  int
	Verified  bool
}

func CheckPersonEnrollment(ctx context.Context, tx pgx.Tx, ws, seq, pid string, verifiedOnly, lock bool) (PersonEnrollment, error) {
	var p PersonEnrollment
	var state string
	if lock {
		if err := lockEnrollment(ctx, tx, ws, seq); err != nil {
			return p, err
		}
	}
	query := `SELECT coalesce(p.accepted_fields->>'email',''),p.company_entity_id,
	CASE WHEN addr.updated_at > checked.updated_at THEN ''
	     WHEN lower(coalesce(v.fact->>'email',p.accepted_fields->>'email',''))<>lower(coalesce(p.accepted_fields->>'email','')) THEN ''
	     ELSE coalesce(v.fact->>'status',v.fact #>> '{}','') END
	FROM person_entities p CROSS JOIN LATERAL (
	 SELECT CASE WHEN nullif(p.accepted_fields->>'email_verify_status','') IS NOT NULL THEN 'email_verify_status' ELSE 'email_verify' END AS key
	) k CROSS JOIN LATERAL (SELECT p.accepted_fields->k.key AS fact) v
	LEFT JOIN record_field_owners addr ON addr.workspace_id=p.workspace_id AND addr.record_id=p.id AND addr.record_type='person' AND addr.field_name='email'
	LEFT JOIN record_field_owners checked ON checked.workspace_id=p.workspace_id AND checked.record_id=p.id AND checked.record_type='person' AND checked.field_name=k.key
	WHERE p.workspace_id=$1 AND p.id=$2`
	if lock {
		query += " FOR SHARE OF p"
	}
	err := tx.QueryRow(ctx, query, ws, pid).Scan(&p.Email, &p.CompanyID, &state)
	if err != nil {
		return p, err
	}
	p.Email = emailnorm.Normalize(p.Email)
	err = tx.QueryRow(ctx, `SELECT id FROM outreach_enrollments WHERE workspace_id=$1 AND sequence_id=$2 AND (person_entity_id=$3 OR to_email_snapshot=$4) ORDER BY id LIMIT 1`, ws, seq, pid, p.Email).Scan(&p.Existing)
	if err == nil {
		return p, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return p, err
	}
	if p.Email == "" {
		return p, ErrNoEmail
	}
	suppressed, err := IsSuppressed(ctx, tx, ws, p.Email)
	if err != nil {
		return p, err
	}
	if suppressed {
		return p, ErrPersonSuppressed
	}
	switch strings.ToLower(strings.TrimSpace(state)) {
	case "spamtrap", "abuse", "do_not_mail":
		return p, ErrPersonSuppressed
	case "invalid", "undeliverable", "not_valid":
		return p, ErrInvalidEmail
	case "valid", "verified", "deliverable":
		p.Verified = true
	}
	if verifiedOnly && !p.Verified {
		return p, ErrUnverifiedEmail
	}
	return p, nil
}

func lockEnrollment(ctx context.Context, tx pgx.Tx, ws, seq string) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, ws+"|enroll-sequence|"+seq)
	return err
}

func EnrollPerson(ctx context.Context, tx pgx.Tx, ws, seq, pid, source string, consent time.Time) (int, bool, error) {
	return EnrollCheckedPerson(ctx, tx, ws, seq, pid, source, consent, false)
}
func EnrollCheckedPerson(ctx context.Context, tx pgx.Tx, ws, seq, pid, source string, consent time.Time, verifiedOnly bool) (int, bool, error) {
	p, err := CheckPersonEnrollment(ctx, tx, ws, seq, pid, verifiedOnly, true)
	if err != nil || p.Existing != 0 {
		return p.Existing, false, err
	}
	var id int
	err = tx.QueryRow(ctx, `INSERT INTO outreach_enrollments(workspace_id,sequence_id,person_entity_id,company_entity_id,to_email_snapshot,consent_source,consent_at,current_step,status,next_send_at,sent_count,soft_bounce_count) VALUES($1,$2,$3,$4,$5,$6,$7,0,'pending',now(),0,0) RETURNING id`, ws, seq, pid, p.CompanyID, p.Email, source, consent).Scan(&id)
	return id, err == nil, err
}
