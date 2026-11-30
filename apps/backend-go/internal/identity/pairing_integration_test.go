//go:build integration

package identity

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/testpg"
)

const pairTTL = 5 * time.Minute

func TestPairingHappyPathMintsOneSessionForTheApprover(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 4)
	st := NewStore(pool)
	u := sessionUser(t, st, "pair-happy")
	desk := newSess(t, st, u.ID, "")

	p, code, err := st.CreatePairing(ctx, u.ID, desk.ID, "", []string{"pwd"}, pairTTL)
	if err != nil || p.Status != PairingPending || len(code) != PairingCodeLen || p.VerificationCode != "" {
		t.Fatalf("create: %+v %q %v", p, code, err)
	}
	// Only hashes are stored.
	var stored int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM auth_pairings WHERE id = $1 AND (code_hash = $2 OR claim_hash = $2)`, p.ID, code).Scan(&stored); err != nil || stored != 0 {
		t.Fatalf("code stored in the clear: %d %v", stored, err)
	}
	// Typed with separators and in lower case, as a person would.
	typed := strings.ToLower(code[:4] + "-" + code[4:8] + " " + code[8:])
	claim, err := st.ClaimPairing(ctx, " "+typed+" ", "  Pixel 9\n", "android", "")
	if err != nil || claim.Token == "" || len(claim.VerificationCode) != 6 {
		t.Fatalf("claim: %+v %v", claim, err)
	}
	if _, err := st.RedeemPairing(ctx, claim.Token, sessTTL); !errors.Is(err, ErrPairingWaiting) {
		t.Fatalf("redeem before approval: %v", err)
	}
	seen, err := st.PairingForOwner(ctx, u.ID, desk.ID, p.ID)
	if err != nil || seen.Status != PairingClaimed || seen.DeviceLabel != "Pixel 9" || seen.Platform != "android" || seen.VerificationCode != claim.VerificationCode {
		t.Fatalf("owner view: %+v %v", seen, err)
	}
	if got, err := st.ApprovePairing(ctx, u.ID, desk.ID, p.ID); err != nil || got.Status != PairingApproved {
		t.Fatalf("approve: %+v %v", got, err)
	}
	ps, err := st.RedeemPairing(ctx, claim.Token, sessTTL)
	if err != nil {
		t.Fatalf("redeem: %v", err)
	}
	s := ps.Session
	if s.UserID != u.ID || s.AuthMethod != "pairing" || s.DeviceLabel != "Pixel 9" || s.Platform != "android" || s.Workspace != "" ||
		s.RefreshGen != 1 || ps.Username != "pair-happy" || len(ps.AMR) != 1 || ps.AMR[0] != "pwd" || s.ID == desk.ID {
		t.Fatalf("paired session: %+v", ps)
	}
	if ok, _ := st.SessionActive(ctx, s.ID, u.ID); !ok {
		t.Fatal("paired session is not active")
	}
	// Single use: the claim token and the code are both spent.
	if _, err := st.RedeemPairing(ctx, claim.Token, sessTTL); !errors.Is(err, ErrPairingUsed) {
		t.Fatalf("second redeem: %v", err)
	}
	if _, err := st.ClaimPairing(ctx, code, "Other", "ios", ""); !errors.Is(err, ErrPairingUsed) {
		t.Fatalf("second claim: %v", err)
	}
	if got, _ := st.PairingForOwner(ctx, u.ID, desk.ID, p.ID); got.Status != PairingUsed || got.VerificationCode == "" {
		t.Fatalf("after use: %+v", got)
	}
	// The paired phone is an ordinary session: listed with the desktop, and revocable from it.
	if list, _ := st.ListSessions(ctx, u.ID, ""); len(list) != 2 {
		t.Fatalf("sessions: %+v", list)
	}
	if ok, err := st.RevokeSession(ctx, u.ID, s.ID, "", RevokedByUser); err != nil || !ok {
		t.Fatalf("revoke paired session: %v %v", ok, err)
	}
}

func TestPairingCodeIsSingleUseAndUnknownCodesAreNotFound(t *testing.T) {
	ctx := context.Background()
	st := NewStore(testpg.NewAppPool(t, 4))
	u := sessionUser(t, st, "pair-single")
	desk := newSess(t, st, u.ID, "")
	_, code, err := st.CreatePairing(ctx, u.ID, desk.ID, "", nil, pairTTL)
	if err != nil {
		t.Fatal(err)
	}
	first, err := st.ClaimPairing(ctx, code, "First", "ios", "")
	if err != nil {
		t.Fatal(err)
	}
	// A second phone with the same code (a photographed QR) gets nothing, and does not disturb the first.
	if _, err := st.ClaimPairing(ctx, code, "Second", "android", ""); !errors.Is(err, ErrPairingUsed) {
		t.Fatalf("second claim: %v", err)
	}
	for _, bad := range []string{"", "000000000000", "not-a-code", code[:11], code + "0"} {
		if _, err := st.ClaimPairing(ctx, bad, "x", "ios", ""); !errors.Is(err, ErrPairingNotFound) {
			t.Errorf("claim %q: %v", bad, err)
		}
	}
	for _, bad := range []string{"", "nope", first.Token + "x", code} {
		if _, err := st.RedeemPairing(ctx, bad, sessTTL); !errors.Is(err, ErrPairingNotFound) {
			t.Errorf("redeem %q: %v", bad, err)
		}
	}
	if _, err := st.RedeemPairing(ctx, first.Token, sessTTL); !errors.Is(err, ErrPairingWaiting) {
		t.Fatalf("first phone after the others: %v", err)
	}
}

func TestPairingExpires(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 4)
	st := NewStore(pool)
	u := sessionUser(t, st, "pair-expiry")
	desk := newSess(t, st, u.ID, "")
	expire := func(id string) {
		t.Helper()
		if _, err := pool.Exec(ctx, `UPDATE auth_pairings SET expires_at = now() - interval '1 second' WHERE id = $1`, id); err != nil {
			t.Fatal(err)
		}
	}
	// Never presented.
	p, code, _ := st.CreatePairing(ctx, u.ID, desk.ID, "", nil, pairTTL)
	expire(p.ID)
	if _, err := st.ClaimPairing(ctx, code, "x", "ios", ""); !errors.Is(err, ErrPairingExpired) {
		t.Fatalf("claim after expiry: %v", err)
	}
	if got, _ := st.PairingForOwner(ctx, u.ID, desk.ID, p.ID); got.Status != PairingExpired {
		t.Fatalf("owner view: %+v", got)
	}
	// Presented, never approved: the approval comes too late.
	p, code, _ = st.CreatePairing(ctx, u.ID, desk.ID, "", nil, pairTTL)
	claim, err := st.ClaimPairing(ctx, code, "x", "ios", "")
	if err != nil {
		t.Fatal(err)
	}
	expire(p.ID)
	if _, err := st.ApprovePairing(ctx, u.ID, desk.ID, p.ID); !errors.Is(err, ErrPairingExpired) {
		t.Fatalf("approve after expiry: %v", err)
	}
	if _, err := st.RedeemPairing(ctx, claim.Token, sessTTL); !errors.Is(err, ErrPairingExpired) {
		t.Fatalf("redeem after expiry: %v", err)
	}
	// Approved, never collected.
	p, code, _ = st.CreatePairing(ctx, u.ID, desk.ID, "", nil, pairTTL)
	claim, _ = st.ClaimPairing(ctx, code, "x", "ios", "")
	if _, err := st.ApprovePairing(ctx, u.ID, desk.ID, p.ID); err != nil {
		t.Fatal(err)
	}
	expire(p.ID)
	if _, err := st.RedeemPairing(ctx, claim.Token, sessTTL); !errors.Is(err, ErrPairingExpired) {
		t.Fatalf("redeem an approval that expired: %v", err)
	}
	if list, _ := st.ListSessions(ctx, u.ID, ""); len(list) != 1 {
		t.Fatalf("an expired pairing left a session: %+v", list)
	}
}

// An approval given just before the code runs out still leaves the phone two minutes to collect.
func TestApprovalExtendsTheCollectionWindow(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 4)
	st := NewStore(pool)
	u := sessionUser(t, st, "pair-window")
	desk := newSess(t, st, u.ID, "")
	p, code, _ := st.CreatePairing(ctx, u.ID, desk.ID, "", nil, pairTTL)
	if _, err := st.ClaimPairing(ctx, code, "x", "ios", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE auth_pairings SET expires_at = now() + interval '3 seconds' WHERE id = $1`, p.ID); err != nil {
		t.Fatal(err)
	}
	got, err := st.ApprovePairing(ctx, u.ID, desk.ID, p.ID)
	if err != nil {
		t.Fatal(err)
	}
	if left := time.Until(got.ExpiresAt); left < 100*time.Second || left > 130*time.Second {
		t.Fatalf("collection window after approval: %v", left)
	}
}

func TestDenyAndReplaceEndAChallenge(t *testing.T) {
	ctx := context.Background()
	st := NewStore(testpg.NewAppPool(t, 4))
	u := sessionUser(t, st, "pair-deny")
	desk := newSess(t, st, u.ID, "")

	p, code, _ := st.CreatePairing(ctx, u.ID, desk.ID, "", nil, pairTTL)
	claim, _ := st.ClaimPairing(ctx, code, "Stranger", "android", "")
	if got, err := st.DenyPairing(ctx, u.ID, desk.ID, p.ID); err != nil || got.Status != PairingDenied {
		t.Fatalf("deny: %+v %v", got, err)
	}
	if _, err := st.RedeemPairing(ctx, claim.Token, sessTTL); !errors.Is(err, ErrPairingDenied) {
		t.Fatalf("redeem after deny: %v", err)
	}
	for name, call := range map[string]func() error{
		"approve": func() error { _, err := st.ApprovePairing(ctx, u.ID, desk.ID, p.ID); return err },
		"deny":    func() error { _, err := st.DenyPairing(ctx, u.ID, desk.ID, p.ID); return err },
	} {
		if err := call(); !errors.Is(err, ErrPairingState) {
			t.Errorf("%s after deny: %v", name, err)
		}
	}
	// Approval can be withdrawn until the phone has collected.
	p, code, _ = st.CreatePairing(ctx, u.ID, desk.ID, "", nil, pairTTL)
	claim, _ = st.ClaimPairing(ctx, code, "Phone", "ios", "")
	if _, err := st.ApprovePairing(ctx, u.ID, desk.ID, p.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DenyPairing(ctx, u.ID, desk.ID, p.ID); err != nil {
		t.Fatalf("deny after approve: %v", err)
	}
	if _, err := st.RedeemPairing(ctx, claim.Token, sessTTL); !errors.Is(err, ErrPairingDenied) {
		t.Fatalf("redeem a withdrawn approval: %v", err)
	}
	// Asking for a new code withdraws the one on screen, claimed or not.
	old, oldCode, _ := st.CreatePairing(ctx, u.ID, desk.ID, "", nil, pairTTL)
	if _, _, err := st.CreatePairing(ctx, u.ID, desk.ID, "", nil, pairTTL); err != nil {
		t.Fatal(err)
	}
	if got, _ := st.PairingForOwner(ctx, u.ID, desk.ID, old.ID); got.Status != PairingCancelled {
		t.Fatalf("replaced challenge: %+v", got)
	}
	if _, err := st.ClaimPairing(ctx, oldCode, "x", "ios", ""); !errors.Is(err, ErrPairingExpired) {
		t.Fatalf("claim a replaced code: %v", err)
	}
	// Nothing but an approval can be approved.
	fresh, _, _ := st.CreatePairing(ctx, u.ID, desk.ID, "", nil, pairTTL)
	if _, err := st.ApprovePairing(ctx, u.ID, desk.ID, fresh.ID); !errors.Is(err, ErrPairingState) {
		t.Fatalf("approve an unclaimed challenge: %v", err)
	}
	if list, _ := st.ListSessions(ctx, u.ID, ""); len(list) != 1 {
		t.Fatalf("denied pairings left sessions: %+v", list)
	}
}

// Only the session that showed the code can see, approve or deny it: not another user, and not another session
// of the same user.
func TestPairingBelongsToTheSessionThatCreatedIt(t *testing.T) {
	ctx := context.Background()
	st := NewStore(testpg.NewAppPool(t, 4))
	a, b := sessionUser(t, st, "pair-owner-a"), sessionUser(t, st, "pair-owner-b")
	desk, otherDesk, foreign := newSess(t, st, a.ID, ""), newSess(t, st, a.ID, ""), newSess(t, st, b.ID, "")
	p, code, _ := st.CreatePairing(ctx, a.ID, desk.ID, "", nil, pairTTL)
	claim, _ := st.ClaimPairing(ctx, code, "Phone", "ios", "")
	for name, who := range map[string]Session{"another user": foreign, "another session of the same user": otherDesk} {
		if _, err := st.PairingForOwner(ctx, who.UserID, who.ID, p.ID); !errors.Is(err, ErrPairingNotFound) {
			t.Errorf("%s reads: %v", name, err)
		}
		if _, err := st.ApprovePairing(ctx, who.UserID, who.ID, p.ID); !errors.Is(err, ErrPairingNotFound) {
			t.Errorf("%s approves: %v", name, err)
		}
		if _, err := st.DenyPairing(ctx, who.UserID, who.ID, p.ID); !errors.Is(err, ErrPairingNotFound) {
			t.Errorf("%s denies: %v", name, err)
		}
	}
	// A user id paired with someone else's session id does not help either.
	if _, err := st.ApprovePairing(ctx, b.ID, desk.ID, p.ID); !errors.Is(err, ErrPairingNotFound) {
		t.Errorf("mixed identity approves: %v", err)
	}
	if _, err := st.RedeemPairing(ctx, claim.Token, sessTTL); !errors.Is(err, ErrPairingWaiting) {
		t.Fatalf("challenge disturbed by foreign callers: %v", err)
	}
	if _, err := st.PairingForOwner(ctx, a.ID, desk.ID, "no-such-pairing"); !errors.Is(err, ErrPairingNotFound) {
		t.Errorf("unknown id: %v", err)
	}
}

// The phone gets the approver's SSO scope and authentication methods, never more.
func TestPairedSessionInheritsTheApproversScope(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 4)
	st := NewStore(pool)
	ws := "ws-pair-" + t.Name()
	if _, err := pool.Exec(ctx, `INSERT INTO workspaces (id, name, slug) VALUES ($1::varchar, $1::text, $1::text) ON CONFLICT DO NOTHING`, ws); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM workspaces WHERE id = $1`, ws) })
	u := sessionUser(t, st, "pair-scope")
	sso := newSess(t, st, u.ID, ws)
	p, code, err := st.CreatePairing(ctx, u.ID, sso.ID, ws, []string{"sso"}, pairTTL)
	if err != nil {
		t.Fatal(err)
	}
	claim, _ := st.ClaimPairing(ctx, code, "Phone", "ios", "")
	if _, err := st.ApprovePairing(ctx, u.ID, sso.ID, p.ID); err != nil {
		t.Fatal(err)
	}
	ps, err := st.RedeemPairing(ctx, claim.Token, sessTTL)
	if err != nil || ps.Session.Workspace != ws || len(ps.AMR) != 1 || ps.AMR[0] != "sso" {
		t.Fatalf("paired from an SSO session: %+v %v", ps, err)
	}
}

// Approval counts only while the approver is still signed in with the approving session and still an active user.
func TestRedeemRequiresTheApproverToStillBeSignedIn(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 4)
	st := NewStore(pool)
	approved := func(name string) (User, Session, PairingClaim) {
		t.Helper()
		u := sessionUser(t, st, name)
		desk := newSess(t, st, u.ID, "")
		p, code, _ := st.CreatePairing(ctx, u.ID, desk.ID, "", nil, pairTTL)
		claim, _ := st.ClaimPairing(ctx, code, "Phone", "ios", "")
		if _, err := st.ApprovePairing(ctx, u.ID, desk.ID, p.ID); err != nil {
			t.Fatal(err)
		}
		return u, desk, claim
	}
	u, desk, claim := approved("pair-approver-out")
	if _, err := st.RevokeSession(ctx, u.ID, desk.ID, "", RevokedSignOut); err != nil {
		t.Fatal(err)
	}
	if _, err := st.RedeemPairing(ctx, claim.Token, sessTTL); !errors.Is(err, ErrPairingDenied) {
		t.Fatalf("approver signed out: %v", err)
	}
	if _, err := st.RedeemPairing(ctx, claim.Token, sessTTL); !errors.Is(err, ErrPairingDenied) {
		t.Fatalf("again: %v", err)
	}
	u, _, claim = approved("pair-approver-off")
	if _, err := pool.Exec(ctx, `UPDATE users SET is_active = false WHERE id = $1`, u.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.RedeemPairing(ctx, claim.Token, sessTTL); !errors.Is(err, ErrPairingDenied) {
		t.Fatalf("approver deactivated: %v", err)
	}
	if list, _ := st.ListSessions(ctx, u.ID, ""); len(list) != 1 {
		t.Fatalf("a refused pairing left a session: %+v", list)
	}
}

// The phone polling from two connections at the moment of approval still gets exactly one session.
func TestConcurrentRedeemsYieldOneSession(t *testing.T) {
	ctx := context.Background()
	st := NewStore(testpg.NewAppPool(t, 8))
	u := sessionUser(t, st, "pair-race")
	desk := newSess(t, st, u.ID, "")
	p, code, _ := st.CreatePairing(ctx, u.ID, desk.ID, "", nil, pairTTL)
	claim, _ := st.ClaimPairing(ctx, code, "Phone", "ios", "")
	if _, err := st.ApprovePairing(ctx, u.ID, desk.ID, p.ID); err != nil {
		t.Fatal(err)
	}
	const n = 6
	errs := make([]error, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, errs[i] = st.RedeemPairing(ctx, claim.Token, sessTTL)
		}()
	}
	wg.Wait()
	won := 0
	for _, err := range errs {
		switch {
		case err == nil:
			won++
		case !errors.Is(err, ErrPairingUsed):
			t.Fatalf("loser: %v", err)
		}
	}
	if list, _ := st.ListSessions(ctx, u.ID, ""); won != 1 || len(list) != 2 {
		t.Fatalf("%d redeems succeeded, sessions: %+v", won, list)
	}
}

// Two phones presenting the same code at once: one claims it.
func TestConcurrentClaimsYieldOneClaim(t *testing.T) {
	ctx := context.Background()
	st := NewStore(testpg.NewAppPool(t, 8))
	u := sessionUser(t, st, "pair-claim-race")
	desk := newSess(t, st, u.ID, "")
	_, code, _ := st.CreatePairing(ctx, u.ID, desk.ID, "", nil, pairTTL)
	const n = 6
	errs := make([]error, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, errs[i] = st.ClaimPairing(ctx, code, "Phone", "ios", "")
		}()
	}
	wg.Wait()
	won := 0
	for _, err := range errs {
		switch {
		case err == nil:
			won++
		case !errors.Is(err, ErrPairingUsed):
			t.Fatalf("loser: %v", err)
		}
	}
	if won != 1 {
		t.Fatalf("%d claims succeeded", won)
	}
}
