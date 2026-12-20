package outreachstore

import (
	"context"
	"errors"
	"github.com/jackc/pgx/v5"
	"testing"
)

type verificationTestRow struct{ scan func(...any) error }

func (r verificationTestRow) Scan(dest ...any) error { return r.scan(dest...) }

type verificationTestTx struct {
	pgx.Tx
	status string
	calls  int
}

func (tx *verificationTestTx) QueryRow(_ context.Context, _ string, _ ...any) pgx.Row {
	tx.calls++
	switch tx.calls {
	case 1:
		return verificationTestRow{func(dest ...any) error {
			*dest[0].(*string) = "person@example.com"
			*dest[1].(**string) = nil
			*dest[2].(*string) = tx.status
			return nil
		}}
	case 2:
		return verificationTestRow{func(...any) error { return pgx.ErrNoRows }}
	default:
		return verificationTestRow{func(dest ...any) error { *dest[0].(*bool) = false; return nil }}
	}
}
func TestCheckPersonEnrollmentRejectsDoNotMailVerdicts(t *testing.T) {
	for _, status := range []string{"spamtrap", "abuse", "do_not_mail", "  Do_NoT_Mail  "} {
		t.Run(status, func(t *testing.T) {
			tx := &verificationTestTx{status: status}
			_, err := CheckPersonEnrollment(context.Background(), tx, "workspace", "sequence", "person", false, false)
			if !errors.Is(err, ErrPersonSuppressed) {
				t.Fatalf("status %q: got %v, want suppression", status, err)
			}
		})
	}
}

func TestCheckPersonEnrollmentOtherVerdicts(t *testing.T) {
	for _, tc := range []struct {
		status       string
		verifiedOnly bool
		wantVerified bool
		wantErr      error
	}{
		{status: "valid", wantVerified: true},
		{status: "invalid", wantErr: ErrInvalidEmail},
		{status: "unknown"},
		{status: "unknown", verifiedOnly: true, wantErr: ErrUnverifiedEmail},
	} {
		t.Run(tc.status+map[bool]string{true: "_verified_only"}[tc.verifiedOnly], func(t *testing.T) {
			tx := &verificationTestTx{status: tc.status}
			person, err := CheckPersonEnrollment(context.Background(), tx, "workspace", "sequence", "person", tc.verifiedOnly, false)
			if !errors.Is(err, tc.wantErr) || person.Verified != tc.wantVerified {
				t.Fatalf("got verified=%v err=%v; want verified=%v err=%v", person.Verified, err, tc.wantVerified, tc.wantErr)
			}
		})
	}
}
