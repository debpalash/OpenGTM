package identity

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/db/gen"
)

// Device sessions (auth_sessions, identity plane). One row per signed-in device; the tokens of a sign-in carry
// its id, so a revoked row ends that device's access. See docs/go-port/runbooks/device-sessions.md.

// ErrSessionInvalid is the only error callers see for a refresh that must be refused: an unknown, revoked or
// expired session, another user's, or a refresh token that was already replaced.
var ErrSessionInvalid = errors.New("session is not valid")

// Why a session was revoked (auth_sessions.revoked_reason).
const (
	RevokedSignOut  = "sign_out"       // the device signed out
	RevokedByUser   = "revoked"        // revoked from the devices list of another session
	RevokedReuse    = "refresh_reuse"  // a replaced refresh token was presented again
	RevokedPassword = "password_reset" // an administrator set a new password
)

// Platforms a client may report. Anything else is stored as "unknown".
var sessionPlatforms = map[string]bool{"web": true, "desktop": true, "ios": true, "android": true}

const maxDeviceLabelRunes = 120

// Session is one device session.
type Session struct {
	ID          string
	UserID      int32
	Workspace   string // SSO scope of its tokens; "" when unscoped
	DeviceLabel string
	Platform    string
	AuthMethod  string
	RefreshGen  int32 // generation of the refresh token to issue; 0 when the session has none
	CreatedAt   time.Time
	LastUsedAt  time.Time
	ExpiresAt   time.Time
}

func sessionFromRow(r gen.AuthSession) Session {
	return Session{
		ID: r.ID, UserID: r.UserID, Workspace: r.WorkspaceID.String, DeviceLabel: r.DeviceLabel, Platform: r.Platform,
		AuthMethod: r.AuthMethod, RefreshGen: r.RefreshGen,
		CreatedAt: r.CreatedAt.Time, LastUsedAt: r.LastUsedAt.Time, ExpiresAt: r.ExpiresAt.Time,
	}
}

// NewSession describes a sign-in.
type NewSession struct {
	UserID      int32
	Workspace   string // SSO scope; "" when unscoped
	DeviceLabel string // what the client calls itself; cleaned and capped here
	Platform    string // web, desktop, ios or android; anything else is stored as unknown
	UserAgent   string // names the device when the client sent no label
	AuthMethod  string // pwd, sso or pairing
	// TTL is how long the session lasts without being renewed: the refresh-token lifetime when a refresh token is
	// issued, otherwise the access-token lifetime.
	TTL     time.Duration
	Refresh bool // a refresh token is issued (generation 1)
}

// CleanDeviceLabel trims a client-supplied device name, drops control and format characters and caps its length.
func CleanDeviceLabel(s string) string {
	var b strings.Builder
	n := 0
	for _, r := range strings.TrimSpace(s) {
		if r == utf8.RuneError || unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			continue
		}
		if n++; n > maxDeviceLabelRunes {
			break
		}
		b.WriteRune(r)
	}
	return strings.TrimSpace(b.String())
}

// DeviceFromUserAgent names a device from its User-Agent header ("Chrome on Windows"), "" when nothing is recognised.
// It only labels a row in the user's own devices list; nothing is decided on it.
func DeviceFromUserAgent(ua string) string {
	has := func(s string) bool { return strings.Contains(ua, s) }
	var app, os string
	switch {
	case has("Electron/"):
		app = "OpenGTM desktop"
	case has("Edg/"), has("EdgA/"), has("EdgiOS/"):
		app = "Edge"
	case has("OPR/"):
		app = "Opera"
	case has("Firefox/"), has("FxiOS/"):
		app = "Firefox"
	case has("Chrome/"), has("CriOS/"):
		app = "Chrome"
	case has("Safari/"):
		app = "Safari"
	}
	switch {
	case has("Android"):
		os = "Android"
	case has("iPhone"), has("iPad"), has("iPod"):
		os = "iOS"
	case has("Windows"):
		os = "Windows"
	case has("Macintosh"), has("Mac OS X"):
		os = "macOS"
	case has("CrOS"):
		os = "ChromeOS"
	case has("Linux"):
		os = "Linux"
	}
	switch {
	case app != "" && os != "":
		return app + " on " + os
	case app != "":
		return app
	}
	return os
}

func (n NewSession) params() gen.InsertAuthSessionParams {
	label := CleanDeviceLabel(n.DeviceLabel)
	if label == "" {
		label = DeviceFromUserAgent(n.UserAgent)
	}
	platform := strings.ToLower(strings.TrimSpace(n.Platform))
	if !sessionPlatforms[platform] {
		platform = "unknown"
	}
	method := n.AuthMethod
	if method == "" {
		method = "pwd"
	}
	p := gen.InsertAuthSessionParams{
		UserID: n.UserID, DeviceLabel: label, Platform: platform, AuthMethod: method, TtlSeconds: n.TTL.Seconds(),
	}
	if n.Workspace != "" {
		p.WorkspaceID = pgtype.Text{String: n.Workspace, Valid: true}
	}
	if n.Refresh {
		p.RefreshGen = 1
	}
	return p
}

// CreateSession records a sign-in. Rows of the same user that nobody could use for thirty days are removed first.
func (s *Store) CreateSession(ctx context.Context, n NewSession) (Session, error) {
	if err := s.q.PruneAuthSessions(ctx, n.UserID); err != nil {
		return Session{}, err
	}
	r, err := s.q.InsertAuthSession(ctx, n.params())
	if err != nil {
		return Session{}, err
	}
	return sessionFromRow(r), nil
}

func scopeArg(scope string) pgtype.Text {
	return pgtype.Text{String: scope, Valid: scope != ""}
}

// SessionActive reports whether session sid of user uid may still be used, and records the use (at most every five
// minutes). An unknown id, a revoked or expired row and another user's row are all "no".
func (s *Store) SessionActive(ctx context.Context, sid string, uid int32) (bool, error) {
	r, err := s.q.CheckAuthSession(ctx, sid)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return r.Active && r.UserID == uid, nil
}

// ListSessions returns the usable sessions of user uid, most recently used first. A non-empty scope (the caller's
// own SSO workspace) limits the list to sessions of that scope.
func (s *Store) ListSessions(ctx context.Context, uid int32, scope string) ([]Session, error) {
	rows, err := s.q.ListAuthSessions(ctx, gen.ListAuthSessionsParams{UserID: uid, WorkspaceID: scopeArg(scope)})
	if err != nil {
		return nil, err
	}
	out := make([]Session, len(rows))
	for i, r := range rows {
		out[i] = sessionFromRow(r)
	}
	return out, nil
}

// RevokeSession ends session sid of user uid and reports whether a usable session was ended. With a non-empty
// scope only a session of that SSO workspace matches.
func (s *Store) RevokeSession(ctx context.Context, uid int32, sid, scope, reason string) (bool, error) {
	n, err := s.q.RevokeAuthSession(ctx, gen.RevokeAuthSessionParams{ID: sid, UserID: uid, WorkspaceID: scopeArg(scope), Reason: reason})
	return n > 0, err
}

// RevokeOtherSessions ends every usable session of user uid except keep ("" keeps none) and returns how many.
func (s *Store) RevokeOtherSessions(ctx context.Context, uid int32, keep, scope, reason string) (int64, error) {
	return s.q.RevokeOtherAuthSessions(ctx, gen.RevokeOtherAuthSessionsParams{UserID: uid, KeepID: keep, WorkspaceID: scopeArg(scope), Reason: reason})
}

func within(now, since pgtype.Timestamptz, grace time.Duration) bool {
	return since.Valid && now.Valid && now.Time.Sub(since.Time) <= grace
}

func usable(r gen.AuthSession, now pgtype.Timestamptz) bool {
	return !r.RevokedAt.Valid && r.ExpiresAt.Valid && now.Valid && r.ExpiresAt.Time.After(now.Time)
}

// RotateRefresh exchanges refresh-token generation tokenGen of session sid and returns the session with the
// generation to issue next. The newest generation rotates the session and extends it by ttl. The generation just
// replaced is honoured for grace after the rotation and gets the newest generation again without rotating: that is
// a second tab or window sharing the stored token, or a retry after a lost response. Any other generation is a
// replaced token coming back, which means two parties hold tokens of this session: the session is revoked.
// scope is the SSO workspace of the presented token and must be the session's.
func (s *Store) RotateRefresh(ctx context.Context, sid string, uid int32, scope string, tokenGen int32, ttl, grace time.Duration) (Session, error) {
	if s.pool == nil {
		return Session{}, errors.New("identity: sessions need a pool")
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Session{}, err
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	q := s.q.WithTx(tx)
	row, err := q.AuthSessionForUpdate(ctx, sid)
	if errors.Is(err, pgx.ErrNoRows) {
		return Session{}, ErrSessionInvalid
	}
	if err != nil {
		return Session{}, err
	}
	r := row.AuthSession
	if r.UserID != uid || r.WorkspaceID.String != scope || r.RefreshGen < 1 || tokenGen < 1 || !usable(r, row.DbNow) {
		return Session{}, ErrSessionInvalid
	}
	out := sessionFromRow(r)
	switch {
	case tokenGen == r.RefreshGen:
		if err := q.RotateAuthSession(ctx, gen.RotateAuthSessionParams{ID: sid, TtlSeconds: ttl.Seconds()}); err != nil {
			return Session{}, err
		}
		out.RefreshGen++
	case tokenGen == r.RefreshGen-1 && within(row.DbNow, r.RotatedAt, grace):
		// The newest generation again; the session is not rotated a second time.
	default:
		if _, err := q.RevokeAuthSession(ctx, gen.RevokeAuthSessionParams{ID: sid, UserID: uid, Reason: RevokedReuse}); err != nil {
			return Session{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return Session{}, err
		}
		return Session{}, ErrSessionInvalid
	}
	if err := tx.Commit(ctx); err != nil {
		return Session{}, err
	}
	return out, nil
}

// LegacyTokenHash is the key under which a refresh token issued before sessions existed is remembered once it has
// been exchanged (SHA-256, hex). The token itself is never stored.
func LegacyTokenHash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// AdoptLegacyRefresh turns a still-valid refresh token from before sessions existed into a session, once. The same
// token presented again within grace joins that session (a second tab, a lost response); presented later it is a
// replaced token coming back and the session is revoked, exactly as in RotateRefresh.
func (s *Store) AdoptLegacyRefresh(ctx context.Context, tokenHash string, n NewSession, grace time.Duration) (Session, error) {
	p := n.params()
	p.RefreshGen = 1
	p.LegacyTokenHash = pgtype.Text{String: tokenHash, Valid: true}
	if err := s.q.PruneAuthSessions(ctx, n.UserID); err != nil {
		return Session{}, err
	}
	r, err := s.q.InsertAuthSession(ctx, p)
	if err == nil {
		return sessionFromRow(r), nil
	}
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23503" {
		return Session{}, ErrSessionInvalid // the token's workspace (or its user) no longer exists
	}
	if !errors.As(err, &pg) || pg.Code != "23505" {
		return Session{}, err
	}
	row, err := s.q.AuthSessionByLegacyHash(ctx, tokenHash)
	if errors.Is(err, pgx.ErrNoRows) {
		return Session{}, ErrSessionInvalid
	}
	if err != nil {
		return Session{}, err
	}
	old := row.AuthSession
	if old.UserID != n.UserID || !usable(old, row.DbNow) {
		return Session{}, ErrSessionInvalid
	}
	if old.RefreshGen == 1 && within(row.DbNow, old.CreatedAt, grace) {
		return sessionFromRow(old), nil
	}
	if _, err := s.q.RevokeAuthSession(ctx, gen.RevokeAuthSessionParams{ID: old.ID, UserID: old.UserID, Reason: RevokedReuse}); err != nil {
		return Session{}, err
	}
	return Session{}, ErrSessionInvalid
}
