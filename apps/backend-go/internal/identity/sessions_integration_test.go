//go:build integration

package identity

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/testpg"
)

const sessTTL = time.Hour

func sessionUser(t *testing.T, st *Store, name string) User {
	t.Helper()
	seed(t, st, name, true, "user")
	u, err := st.ByUsername(context.Background(), name)
	if err != nil {
		t.Fatal(err)
	}
	return u
}

func newSess(t *testing.T, st *Store, uid int32, ws string) Session {
	t.Helper()
	s, err := st.CreateSession(context.Background(), NewSession{UserID: uid, Workspace: ws, DeviceLabel: "test device", Platform: "ios", TTL: sessTTL, Refresh: true})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func revokedReason(t *testing.T, pool *pgxpool.Pool, sid string) string {
	t.Helper()
	var reason *string
	if err := pool.QueryRow(context.Background(), `SELECT revoked_reason FROM auth_sessions WHERE id = $1 AND revoked_at IS NOT NULL`, sid).Scan(&reason); err != nil {
		return ""
	}
	if reason == nil {
		return ""
	}
	return *reason
}

func TestRotateRefreshAdvancesOneGenerationAtATime(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 4)
	st := NewStore(pool)
	u := sessionUser(t, st, "sess-rotate")
	s := newSess(t, st, u.ID, "")
	if s.RefreshGen != 1 || s.Platform != "ios" || s.DeviceLabel != "test device" {
		t.Fatalf("new session: %+v", s)
	}
	for want := int32(2); want <= 4; want++ {
		got, err := st.RotateRefresh(ctx, s.ID, u.ID, "", want-1, sessTTL, 0)
		if err != nil || got.RefreshGen != want {
			t.Fatalf("rotation to %d: %+v %v", want, got, err)
		}
	}
	if ok, err := st.SessionActive(ctx, s.ID, u.ID); err != nil || !ok {
		t.Fatalf("active after rotations: %v %v", ok, err)
	}
}

// The token that was just replaced still works for the grace period and yields the newest generation without
// rotating again; after the grace period it is a replayed token and the whole session ends.
func TestRotateRefreshGraceThenReuseRevokes(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 4)
	st := NewStore(pool)
	u := sessionUser(t, st, "sess-grace")
	s := newSess(t, st, u.ID, "")
	if _, err := st.RotateRefresh(ctx, s.ID, u.ID, "", 1, sessTTL, time.Minute); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ { // generation 1 again, inside the grace period: generation 2 both times
		got, err := st.RotateRefresh(ctx, s.ID, u.ID, "", 1, sessTTL, time.Minute)
		if err != nil || got.RefreshGen != 2 {
			t.Fatalf("grace retry %d: %+v %v", i, got, err)
		}
	}
	if _, err := pool.Exec(ctx, `UPDATE auth_sessions SET rotated_at = now() - interval '2 minutes' WHERE id = $1`, s.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.RotateRefresh(ctx, s.ID, u.ID, "", 1, sessTTL, time.Minute); !errors.Is(err, ErrSessionInvalid) {
		t.Fatalf("replay after grace: %v", err)
	}
	if got := revokedReason(t, pool, s.ID); got != RevokedReuse {
		t.Fatalf("revoked_reason = %q", got)
	}
	// The holder of the newest token is out too: nobody can tell which of the two parties is the owner.
	if _, err := st.RotateRefresh(ctx, s.ID, u.ID, "", 2, sessTTL, time.Minute); !errors.Is(err, ErrSessionInvalid) {
		t.Fatalf("newest generation after revocation: %v", err)
	}
	if ok, _ := st.SessionActive(ctx, s.ID, u.ID); ok {
		t.Fatal("session still active after reuse")
	}
}

func TestRotateRefreshRefusesWhatIsNotTheCallers(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 4)
	st := NewStore(pool)
	a, b := sessionUser(t, st, "sess-own-a"), sessionUser(t, st, "sess-own-b")
	s := newSess(t, st, a.ID, "")
	cases := map[string]func() error{
		"another user": func() error { _, err := st.RotateRefresh(ctx, s.ID, b.ID, "", 1, sessTTL, 0); return err },
		"unknown id":   func() error { _, err := st.RotateRefresh(ctx, "no-such-session", a.ID, "", 1, sessTTL, 0); return err },
		"wrong scope":  func() error { _, err := st.RotateRefresh(ctx, s.ID, a.ID, "ws-other", 1, sessTTL, 0); return err },
		"generation 0": func() error { _, err := st.RotateRefresh(ctx, s.ID, a.ID, "", 0, sessTTL, 0); return err },
	}
	for name, call := range cases {
		if err := call(); !errors.Is(err, ErrSessionInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	// None of those attempts touched the session: its owner still rotates normally.
	if got, err := st.RotateRefresh(ctx, s.ID, a.ID, "", 1, sessTTL, 0); err != nil || got.RefreshGen != 2 {
		t.Fatalf("owner after foreign attempts: %+v %v", got, err)
	}
	if ok, _ := st.SessionActive(ctx, s.ID, b.ID); ok {
		t.Fatal("session reads as active for another user")
	}
	if ok, _ := st.SessionActive(ctx, "no-such-session", a.ID); ok {
		t.Fatal("unknown session reads as active")
	}
}

func TestExpiredAndRefreshlessSessionsCannotRotate(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 4)
	st := NewStore(pool)
	u := sessionUser(t, st, "sess-expired")
	s := newSess(t, st, u.ID, "")
	if _, err := pool.Exec(ctx, `UPDATE auth_sessions SET expires_at = now() - interval '1 second' WHERE id = $1`, s.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.RotateRefresh(ctx, s.ID, u.ID, "", 1, sessTTL, 0); !errors.Is(err, ErrSessionInvalid) {
		t.Fatalf("expired: %v", err)
	}
	if ok, _ := st.SessionActive(ctx, s.ID, u.ID); ok {
		t.Fatal("expired session reads as active")
	}
	// An SSO browser sign-in has no refresh token; one forged for it is refused.
	sso, err := st.CreateSession(ctx, NewSession{UserID: u.ID, AuthMethod: "sso", TTL: sessTTL})
	if err != nil || sso.RefreshGen != 0 {
		t.Fatalf("%+v %v", sso, err)
	}
	if _, err := st.RotateRefresh(ctx, sso.ID, u.ID, "", 1, sessTTL, 0); !errors.Is(err, ErrSessionInvalid) {
		t.Fatalf("refreshless: %v", err)
	}
}

// Two requests with the same token at the same moment (two tabs): one rotates, the other lands in the grace
// period, both end on the same generation, and the session survives.
func TestConcurrentRefreshesShareOneRotation(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 8)
	st := NewStore(pool)
	u := sessionUser(t, st, "sess-concurrent")
	s := newSess(t, st, u.ID, "")
	const n = 6
	gens, errs := make([]int32, n), make([]error, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got, err := st.RotateRefresh(ctx, s.ID, u.ID, "", 1, sessTTL, time.Minute)
			gens[i], errs[i] = got.RefreshGen, err
		}()
	}
	wg.Wait()
	for i := range n {
		if errs[i] != nil || gens[i] != 2 {
			t.Fatalf("request %d: generation %d, %v", i, gens[i], errs[i])
		}
	}
}

func TestAdoptLegacyRefreshOnce(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 4)
	st := NewStore(pool)
	u, other := sessionUser(t, st, "sess-legacy"), sessionUser(t, st, "sess-legacy-other")
	hash := LegacyTokenHash("legacy-token-" + t.Name())
	n := NewSession{UserID: u.ID, UserAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0", TTL: sessTTL}
	first, err := st.AdoptLegacyRefresh(ctx, hash, n, time.Minute)
	if err != nil || first.RefreshGen != 1 || first.DeviceLabel != "Firefox on Linux" {
		t.Fatalf("first: %+v %v", first, err)
	}
	again, err := st.AdoptLegacyRefresh(ctx, hash, n, time.Minute)
	if err != nil || again.ID != first.ID {
		t.Fatalf("within grace: %+v %v", again, err)
	}
	// The same token under another user's name never joins the session.
	if _, err := st.AdoptLegacyRefresh(ctx, hash, NewSession{UserID: other.ID, TTL: sessTTL}, time.Minute); !errors.Is(err, ErrSessionInvalid) {
		t.Fatalf("other user: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE auth_sessions SET created_at = now() - interval '2 minutes' WHERE id = $1`, first.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.AdoptLegacyRefresh(ctx, hash, n, time.Minute); !errors.Is(err, ErrSessionInvalid) {
		t.Fatalf("after grace: %v", err)
	}
	if got := revokedReason(t, pool, first.ID); got != RevokedReuse {
		t.Fatalf("revoked_reason = %q", got)
	}
}

func TestListAndRevokeAreScopedToUserAndSSOWorkspace(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 4)
	st := NewStore(pool)
	ws := "ws-sess-" + t.Name()
	if _, err := pool.Exec(ctx, `INSERT INTO workspaces (id, name, slug) VALUES ($1::varchar, $1::text, $1::text) ON CONFLICT DO NOTHING`, ws); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM workspaces WHERE id = $1`, ws) })
	a, b := sessionUser(t, st, "sess-list-a"), sessionUser(t, st, "sess-list-b")
	plain, scoped, foreign := newSess(t, st, a.ID, ""), newSess(t, st, a.ID, ws), newSess(t, st, b.ID, "")

	ids := func(scope string) map[string]bool {
		rows, err := st.ListSessions(ctx, a.ID, scope)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]bool{}
		for _, r := range rows {
			out[r.ID] = true
		}
		return out
	}
	if got := ids(""); len(got) != 2 || !got[plain.ID] || !got[scoped.ID] {
		t.Fatalf("unscoped list: %v", got)
	}
	if got := ids(ws); len(got) != 1 || !got[scoped.ID] {
		t.Fatalf("scoped list: %v", got)
	}
	// Another user's session, and from an SSO session a session outside its workspace: not found, not revoked.
	if ok, err := st.RevokeSession(ctx, a.ID, foreign.ID, "", RevokedByUser); err != nil || ok {
		t.Fatalf("revoked another user's session: %v %v", ok, err)
	}
	if ok, err := st.RevokeSession(ctx, a.ID, plain.ID, ws, RevokedByUser); err != nil || ok {
		t.Fatalf("scoped caller revoked an unscoped session: %v %v", ok, err)
	}
	if n, err := st.RevokeOtherSessions(ctx, a.ID, scoped.ID, ws, RevokedByUser); err != nil || n != 0 {
		t.Fatalf("scoped revoke-others reached outside its workspace: %d %v", n, err)
	}
	for _, s := range []Session{plain, foreign} {
		if ok, _ := st.SessionActive(ctx, s.ID, s.UserID); !ok {
			t.Fatalf("session %s was revoked", s.ID)
		}
	}
	if n, err := st.RevokeOtherSessions(ctx, a.ID, plain.ID, "", RevokedByUser); err != nil || n != 1 {
		t.Fatalf("revoke others: %d %v", n, err)
	}
	if ok, err := st.RevokeSession(ctx, a.ID, scoped.ID, "", RevokedByUser); err != nil || ok {
		t.Fatalf("revoking an already revoked session reported success: %v %v", ok, err)
	}
	if got := ids(""); len(got) != 1 || !got[plain.ID] {
		t.Fatalf("after revoke others: %v", got)
	}
	if ok, _ := st.SessionActive(ctx, foreign.ID, b.ID); !ok {
		t.Fatal("another user's session was revoked")
	}
}

// Deleting a user removes their sessions; rows long past use are pruned at the next sign-in.
func TestSessionsFollowTheUserAndArePruned(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 4)
	st := NewStore(pool)
	u := sessionUser(t, st, "sess-prune")
	old, stale := newSess(t, st, u.ID, ""), newSess(t, st, u.ID, "")
	if _, err := pool.Exec(ctx, `UPDATE auth_sessions SET expires_at = now() - interval '31 days' WHERE id = $1`, old.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE auth_sessions SET expires_at = now() - interval '1 day' WHERE id = $1`, stale.ID); err != nil {
		t.Fatal(err)
	}
	fresh := newSess(t, st, u.ID, "")
	count := func() (n int) {
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM auth_sessions WHERE user_id = $1`, u.ID).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if got := count(); got != 2 { // stale (kept thirty days) and fresh
		t.Fatalf("rows after prune: %d", got)
	}
	if err := st.Delete(ctx, u.ID); err != nil {
		t.Fatal(err)
	}
	if got := count(); got != 0 {
		t.Fatalf("rows after deleting the user: %d", got)
	}
	if ok, _ := st.SessionActive(ctx, fresh.ID, u.ID); ok {
		t.Fatal("session of a deleted user reads as active")
	}
}

// The bearer check records a use at most every five minutes.
func TestSessionActiveTouchesLastUsedSparingly(t *testing.T) {
	ctx := context.Background()
	pool := testpg.NewAppPool(t, 4)
	st := NewStore(pool)
	u := sessionUser(t, st, "sess-touch")
	s := newSess(t, st, u.ID, "")
	age := func() (secs float64) {
		if err := pool.QueryRow(ctx, `SELECT extract(epoch FROM now() - last_used_at)::float8 FROM auth_sessions WHERE id = $1`, s.ID).Scan(&secs); err != nil {
			t.Fatal(err)
		}
		return secs
	}
	if _, err := pool.Exec(ctx, `UPDATE auth_sessions SET last_used_at = now() - interval '2 minutes' WHERE id = $1`, s.ID); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.SessionActive(ctx, s.ID, u.ID); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if got := age(); got < 100 {
		t.Fatalf("last_used_at moved after two minutes (age %.0fs)", got)
	}
	if _, err := pool.Exec(ctx, `UPDATE auth_sessions SET last_used_at = now() - interval '10 minutes' WHERE id = $1`, s.ID); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.SessionActive(ctx, s.ID, u.ID); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if got := age(); got > 60 {
		t.Fatalf("last_used_at not updated after ten minutes (age %.0fs)", got)
	}
}
