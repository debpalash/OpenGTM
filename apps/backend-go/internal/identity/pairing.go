package identity

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math/big"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/db/gen"
)

// Device pairing (auth_pairings, identity plane): a signed-in session lets a phone sign in as the same user
// without typing the password. See docs/go-port/runbooks/device-pairing.md.

// Pairing states as callers see them. A row past its expiry reads as PairingExpired whatever its stored status.
const (
	PairingPending   = "pending"   // code shown, no phone has presented it
	PairingClaimed   = "claimed"   // a phone presented the code and waits for approval
	PairingApproved  = "approved"  // approved, the phone has not collected its session yet
	PairingUsed      = "used"      // the phone collected its session
	PairingDenied    = "denied"    // refused by the signed-in session
	PairingCancelled = "cancelled" // replaced by a newer code of the same session
	PairingExpired   = "expired"
)

// Errors of the phone's side of pairing. Each maps to one HTTP answer.
var (
	ErrPairingNotFound = errors.New("pairing not found")
	ErrPairingExpired  = errors.New("pairing expired")
	ErrPairingUsed     = errors.New("pairing already used")
	ErrPairingDenied   = errors.New("pairing denied")
	ErrPairingWaiting  = errors.New("pairing awaits approval")
	// ErrPairingState is the signed-in side asking for a step the challenge is not in a state for.
	ErrPairingState = errors.New("pairing is not in that state")
)

// pairingAlphabet is Crockford's base32: no I, L, O or U, so a code read aloud or typed from a screen is unambiguous.
const pairingAlphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

// PairingCodeLen is the length of a pairing code: 12 symbols, 60 bits.
const PairingCodeLen = 12

// NewPairingCode returns a random pairing code.
func NewPairingCode() (string, error) {
	b := make([]byte, PairingCodeLen)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	for i := range b {
		b[i] = pairingAlphabet[b[i]&31] // 256 is a multiple of 32: no modulo bias
	}
	return string(b), nil
}

// NormalizePairingCode maps what a person typed to the code's canonical form: case, spaces and dashes are ignored
// and the look-alikes O, I and L read as 0, 1 and 1. It returns "" for anything that cannot be a code.
func NormalizePairingCode(s string) string {
	var b strings.Builder
	for _, r := range strings.ToUpper(s) {
		switch r {
		case ' ', '-', '\t', '\n', '\r':
			continue
		case 'O':
			r = '0'
		case 'I', 'L':
			r = '1'
		}
		if r > 127 || !strings.ContainsRune(pairingAlphabet, r) {
			return ""
		}
		b.WriteRune(r)
	}
	if b.Len() != PairingCodeLen {
		return ""
	}
	return b.String()
}

func secretHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func newVerificationCode() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return "", err
	}
	s := n.String()
	return strings.Repeat("0", 6-len(s)) + s, nil
}

// Pairing is one pairing challenge.
type Pairing struct {
	ID               string
	UserID           int32
	Status           string // one of the Pairing* states; expiry already applied
	DeviceLabel      string // what the claiming phone called itself; "" before a claim
	Platform         string
	VerificationCode string // shown on the phone and to the approver once claimed
	ExpiresAt        time.Time
}

func pairingFromRow(r gen.AuthPairing, expired bool) Pairing {
	p := Pairing{
		ID: r.ID, UserID: r.UserID, Status: r.Status, DeviceLabel: r.DeviceLabel, Platform: r.Platform,
		VerificationCode: r.VerificationCode.String, ExpiresAt: r.ExpiresAt.Time,
	}
	if expired && (r.Status == PairingPending || r.Status == PairingClaimed || r.Status == PairingApproved) {
		p.Status = PairingExpired
	}
	return p
}

// CreatePairing starts a challenge for the signed-in session sid of user uid and returns it with its one-time code,
// which is not stored. scope and amr are that session's and become the paired session's. Challenges the same
// session left open are withdrawn: a session shows one code at a time.
func (s *Store) CreatePairing(ctx context.Context, uid int32, sid, scope string, amr []string, ttl time.Duration) (Pairing, string, error) {
	code, err := NewPairingCode()
	if err != nil {
		return Pairing{}, "", err
	}
	if amr == nil {
		amr = []string{}
	}
	rawAMR, err := json.Marshal(amr)
	if err != nil {
		return Pairing{}, "", err
	}
	if err := s.q.PruneAuthPairings(ctx, uid); err != nil {
		return Pairing{}, "", err
	}
	if err := s.q.CancelOpenAuthPairings(ctx, sid); err != nil {
		return Pairing{}, "", err
	}
	r, err := s.q.InsertAuthPairing(ctx, gen.InsertAuthPairingParams{
		UserID: uid, CreatedSessionID: sid, WorkspaceID: scopeArg(scope), Amr: rawAMR,
		CodeHash: secretHash(code), TtlSeconds: ttl.Seconds(),
	})
	if err != nil {
		return Pairing{}, "", err
	}
	return pairingFromRow(r, false), code, nil
}

// PairingForOwner returns challenge id as the session that created it sees it. Another user's, another session's
// and an unknown id are all ErrPairingNotFound.
func (s *Store) PairingForOwner(ctx context.Context, uid int32, sid, id string) (Pairing, error) {
	row, err := s.q.AuthPairingForOwner(ctx, gen.AuthPairingForOwnerParams{ID: id, UserID: uid, CreatedSessionID: sid})
	if errors.Is(err, pgx.ErrNoRows) {
		return Pairing{}, ErrPairingNotFound
	}
	if err != nil {
		return Pairing{}, err
	}
	return pairingFromRow(row.AuthPairing, row.Expired), nil
}

// ownerOutcome explains an approve or deny that changed nothing.
func (s *Store) ownerOutcome(ctx context.Context, uid int32, sid, id string) (Pairing, error) {
	p, err := s.PairingForOwner(ctx, uid, sid, id)
	if err != nil {
		return Pairing{}, err
	}
	if p.Status == PairingExpired {
		return p, ErrPairingExpired
	}
	return p, ErrPairingState
}

// ApprovePairing lets the phone that claimed challenge id collect a session. Only the session that created the
// challenge can approve it, and only while a phone is waiting.
func (s *Store) ApprovePairing(ctx context.Context, uid int32, sid, id string) (Pairing, error) {
	r, err := s.q.ApproveAuthPairing(ctx, gen.ApproveAuthPairingParams{ID: id, UserID: uid, CreatedSessionID: sid})
	if errors.Is(err, pgx.ErrNoRows) {
		return s.ownerOutcome(ctx, uid, sid, id)
	}
	if err != nil {
		return Pairing{}, err
	}
	return pairingFromRow(r, false), nil
}

// DenyPairing refuses challenge id, whether or not a phone has claimed it, as long as no session was collected.
func (s *Store) DenyPairing(ctx context.Context, uid int32, sid, id string) (Pairing, error) {
	r, err := s.q.DenyAuthPairing(ctx, gen.DenyAuthPairingParams{ID: id, UserID: uid, CreatedSessionID: sid})
	if errors.Is(err, pgx.ErrNoRows) {
		return s.ownerOutcome(ctx, uid, sid, id)
	}
	if err != nil {
		return Pairing{}, err
	}
	return pairingFromRow(r, false), nil
}

// PairingClaim is what the phone holds after presenting a code.
type PairingClaim struct {
	Token            string // secret; presented again to collect the session
	VerificationCode string // the person compares it with what the approving screen shows
	ExpiresAt        time.Time
}

// ClaimPairing is the phone presenting a code. The first presentation of a pending code claims it; the code is
// then spent. ErrPairingNotFound: no such code. ErrPairingExpired: too late, or replaced by a newer code.
// ErrPairingUsed: presented before.
func (s *Store) ClaimPairing(ctx context.Context, code, deviceLabel, platform, userAgent string) (PairingClaim, error) {
	code = NormalizePairingCode(code)
	if code == "" {
		return PairingClaim{}, ErrPairingNotFound
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return PairingClaim{}, err
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	verification, err := newVerificationCode()
	if err != nil {
		return PairingClaim{}, err
	}
	dev := NewSession{DeviceLabel: deviceLabel, Platform: platform, UserAgent: userAgent}.params()
	r, err := s.q.ClaimAuthPairing(ctx, gen.ClaimAuthPairingParams{
		CodeHash: secretHash(code), ClaimHash: secretHash(token), VerificationCode: verification,
		DeviceLabel: dev.DeviceLabel, Platform: dev.Platform,
	})
	if err == nil {
		return PairingClaim{Token: token, VerificationCode: verification, ExpiresAt: r.ExpiresAt.Time}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return PairingClaim{}, err
	}
	state, err := s.q.AuthPairingStateByCode(ctx, secretHash(code))
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return PairingClaim{}, ErrPairingNotFound
	case err != nil:
		return PairingClaim{}, err
	case state.Status == PairingPending || state.Status == PairingCancelled:
		// Too late, or replaced by a newer code on the same screen: either way, a new code is needed.
		return PairingClaim{}, ErrPairingExpired
	}
	return PairingClaim{}, ErrPairingUsed
}

// PairedSession is the device session a phone collected, with what its tokens must carry.
type PairedSession struct {
	Session  Session
	Username string
	AMR      []string
}

// RedeemPairing is the phone collecting its session with the claim token, once. ErrPairingWaiting until the
// challenge is approved. Approval is honoured only while the approving session is itself still signed in and its
// user active: the paired session gets that session's SSO scope and authentication methods, nothing wider.
func (s *Store) RedeemPairing(ctx context.Context, claimToken string, ttl time.Duration) (PairedSession, error) {
	if s.pool == nil {
		return PairedSession{}, errors.New("identity: pairing needs a pool")
	}
	if claimToken == "" {
		return PairedSession{}, ErrPairingNotFound
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return PairedSession{}, err
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	q := s.q.WithTx(tx)
	row, err := q.AuthPairingByClaimForUpdate(ctx, secretHash(claimToken))
	if errors.Is(err, pgx.ErrNoRows) {
		return PairedSession{}, ErrPairingNotFound
	}
	if err != nil {
		return PairedSession{}, err
	}
	p := row.AuthPairing
	switch {
	case p.Status == PairingUsed:
		return PairedSession{}, ErrPairingUsed
	case p.Status == PairingDenied || p.Status == PairingCancelled:
		return PairedSession{}, ErrPairingDenied
	case row.Expired:
		return PairedSession{}, ErrPairingExpired
	case p.Status == PairingClaimed:
		return PairedSession{}, ErrPairingWaiting
	case p.Status != PairingApproved:
		return PairedSession{}, ErrPairingNotFound
	}
	// The approver must still be who approved: signed in with the same session, and an active user.
	u, err := wrap(q.UserByID(ctx, p.UserID))
	if err != nil && !errors.Is(err, ErrNotFound) {
		return PairedSession{}, err
	}
	userOK := err == nil && u.IsActive
	approver, err := q.CheckAuthSession(ctx, p.CreatedSessionID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return PairedSession{}, err
	}
	if !userOK || err != nil || !approver.Active || approver.UserID != p.UserID {
		if err := q.EndAuthPairing(ctx, gen.EndAuthPairingParams{ID: p.ID, Status: PairingDenied}); err != nil {
			return PairedSession{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return PairedSession{}, err
		}
		return PairedSession{}, ErrPairingDenied
	}
	var amr []string
	if err := json.Unmarshal(p.Amr, &amr); err != nil {
		return PairedSession{}, err
	}
	n := NewSession{
		UserID: p.UserID, Workspace: p.WorkspaceID.String, DeviceLabel: p.DeviceLabel, Platform: p.Platform,
		AuthMethod: "pairing", TTL: ttl, Refresh: true,
	}
	sess, err := q.InsertAuthSession(ctx, n.params())
	if err != nil {
		return PairedSession{}, err
	}
	if err := q.UseAuthPairing(ctx, gen.UseAuthPairingParams{ID: p.ID, SessionID: sess.ID}); err != nil {
		return PairedSession{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return PairedSession{}, err
	}
	return PairedSession{Session: sessionFromRow(sess), Username: u.Username, AMR: amr}, nil
}
