//go:build integration

package push

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/tenancy"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/testpg"
)

// These run as the non-superuser application role, so FORCE ROW LEVEL SECURITY on push_devices applies.

type fakeProvider struct {
	mu   sync.Mutex
	sent []Message
	// fail maps a device token to the error its send returns.
	fail map[string]error
}

func (f *fakeProvider) Send(_ context.Context, m Message) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.fail[m.Token]; err != nil {
		return err
	}
	f.sent = append(f.sent, m)
	return nil
}

func (f *fakeProvider) tokens() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := []string{}
	for _, m := range f.sent {
		out = append(out, m.Token)
	}
	sort.Strings(out)
	return out
}

type fixture struct {
	t    *testing.T
	pool *pgxpool.Pool
	ctx  context.Context
}

func setup(t *testing.T) fixture {
	return fixture{t, testpg.NewAppPool(t, 4), context.Background()}
}

func (f fixture) user(name string) int32 {
	f.t.Helper()
	_, _ = f.pool.Exec(f.ctx, `DELETE FROM users WHERE username = $1`, name)
	var id int32
	if err := f.pool.QueryRow(f.ctx, `INSERT INTO users (username, hashed_password, is_active, is_admin, role)
		VALUES ($1, 'x', true, false, 'user') RETURNING id`, name).Scan(&id); err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(func() { _, _ = f.pool.Exec(context.Background(), `DELETE FROM users WHERE id = $1`, id) })
	return id
}

// workspace creates ws owned by owner with the given extra members.
func (f fixture) workspace(ws string, owner int32, members ...int32) {
	f.t.Helper()
	clean := func() {
		c := context.Background()
		_ = tenancy.InWorkspace(c, f.pool, ws, func(tx pgx.Tx) error {
			_, err := tx.Exec(c, `DELETE FROM push_devices WHERE workspace_id = $1`, ws)
			return err
		})
		_, _ = f.pool.Exec(c, `DELETE FROM workspace_members WHERE workspace_id = $1`, ws)
		_, _ = f.pool.Exec(c, `DELETE FROM workspaces WHERE id = $1`, ws)
	}
	clean()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO workspaces (id, name, slug, owner_id) VALUES ($1::varchar, $1::text, $1::text, $2)`, ws, owner); err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(clean)
	for _, m := range members {
		if _, err := f.pool.Exec(f.ctx, `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')`, ws, m); err != nil {
			f.t.Fatal(err)
		}
	}
}

func (f fixture) register(ws string, d Device) Device {
	f.t.Helper()
	var out Device
	if err := tenancy.InWorkspace(f.ctx, f.pool, ws, func(tx pgx.Tx) (err error) {
		out, err = Upsert(f.ctx, tx, ws, d)
		return err
	}); err != nil {
		f.t.Fatal(err)
	}
	return out
}

func (f fixture) tokensIn(ws string) []string {
	f.t.Helper()
	out := []string{}
	if err := tenancy.InWorkspace(f.ctx, f.pool, ws, func(tx pgx.Tx) error {
		rows, err := tx.Query(f.ctx, `SELECT token FROM push_devices ORDER BY token`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var s string
			if err := rows.Scan(&s); err != nil {
				return err
			}
			out = append(out, s)
		}
		return rows.Err()
	}); err != nil {
		f.t.Fatal(err)
	}
	return out
}

func TestDeliverReachesOnlySubscribedDevicesOfTheWorkspace(t *testing.T) {
	f := setup(t)
	ann, bob := f.user("push-it-ann"), f.user("push-it-bob")
	f.workspace("push-it-a", ann, bob)
	f.workspace("push-it-b", bob)
	origin := "https://gtm.example.org"
	f.register("push-it-a", Device{UserID: ann, Platform: PlatformAndroid, Token: "ann-android", Origin: origin, Events: []string{EventRunCompleted, EventRunFailed}})
	f.register("push-it-a", Device{UserID: ann, Platform: PlatformIOS, Token: "ann-ios", Origin: origin, Events: []string{EventRunFailed}, ShowDetails: true})
	f.register("push-it-a", Device{UserID: bob, Platform: PlatformAndroid, Token: "bob-android", Origin: origin, Events: []string{EventDraftReview}})
	f.register("push-it-a", Device{UserID: bob, Platform: PlatformAndroid, Token: "bob-muted", Origin: origin})
	f.register("push-it-b", Device{UserID: bob, Platform: PlatformAndroid, Token: "bob-other-ws", Origin: origin, Events: Events})

	android, ios := &fakeProvider{}, &fakeProvider{}
	n := New(f.pool, map[string]Provider{PlatformAndroid: android, PlatformIOS: ios}, nil)
	defer n.Close(f.ctx)

	e := Event{Kind: EventRunFailed, Path: "/agents/job1", CollapseKey: "run:job1", Detail: "staffing agencies in Austin"}
	sent, err := n.Deliver(f.ctx, "push-it-a", e)
	if err != nil || sent != 2 {
		t.Fatalf("sent %d, err %v", sent, err)
	}
	if got := android.tokens(); !reflect.DeepEqual(got, []string{"ann-android"}) {
		t.Fatalf("android sends: %v", got)
	}
	if got := ios.tokens(); !reflect.DeepEqual(got, []string{"ann-ios"}) {
		t.Fatalf("ios sends: %v", got)
	}
	wantData := map[string]string{"event": "run.failed", "path": "/agents/job1", "workspace": "push-it-a", "server": origin}
	if m := android.sent[0]; m.Body != "A run failed." || m.Title != "OpenGTM" || !reflect.DeepEqual(m.Data, wantData) || m.CollapseKey != "run:job1" {
		t.Fatalf("android message (details off): %+v", m)
	}
	if m := ios.sent[0]; m.Body != "Run failed: staffing agencies in Austin" || !reflect.DeepEqual(m.Data, wantData) {
		t.Fatalf("ios message (details on): %+v", m)
	}

	// An event no device in the workspace asked for reaches no one.
	f.workspace("push-it-empty", ann)
	if sent, err := n.Deliver(f.ctx, "push-it-empty", e); sent != 0 || err != nil {
		t.Fatalf("empty workspace: %d %v", sent, err)
	}
}

func TestDeliverForgetsTokensTheProviderNoLongerKnows(t *testing.T) {
	f := setup(t)
	ann := f.user("push-it-ann2")
	f.workspace("push-it-c", ann)
	for _, tok := range []string{"alive", "uninstalled", "flaky"} {
		f.register("push-it-c", Device{UserID: ann, Platform: PlatformAndroid, Token: tok, Origin: "https://gtm.example.org", Events: Events})
	}
	p := &fakeProvider{fail: map[string]error{
		"uninstalled": fmt.Errorf("wrapped: %w", ErrUnregistered),
		"flaky":       errors.New("push: fcm: send answered 503 UNAVAILABLE"),
	}}
	n := New(f.pool, map[string]Provider{PlatformAndroid: p}, nil)
	defer n.Close(f.ctx)
	sent, err := n.Deliver(f.ctx, "push-it-c", Event{Kind: EventRunCompleted, Path: "/agents/j"})
	if err != nil || sent != 1 {
		t.Fatalf("sent %d, err %v", sent, err)
	}
	// A temporary failure keeps the device; a dead token is removed.
	if got := f.tokensIn("push-it-c"); !reflect.DeepEqual(got, []string{"alive", "flaky"}) {
		t.Fatalf("devices left: %v", got)
	}
}

func TestDeliverSkipsDevicesOfFormerMembers(t *testing.T) {
	f := setup(t)
	ann, bob := f.user("push-it-ann3"), f.user("push-it-bob3")
	f.workspace("push-it-d", ann, bob)
	f.register("push-it-d", Device{UserID: ann, Platform: PlatformAndroid, Token: "owner", Events: Events})
	f.register("push-it-d", Device{UserID: bob, Platform: PlatformAndroid, Token: "member", Events: Events})
	p := &fakeProvider{}
	n := New(f.pool, map[string]Provider{PlatformAndroid: p}, nil)
	defer n.Close(f.ctx)
	if _, err := f.pool.Exec(f.ctx, `DELETE FROM workspace_members WHERE workspace_id = 'push-it-d' AND user_id = $1`, bob); err != nil {
		t.Fatal(err)
	}
	if sent, err := n.Deliver(f.ctx, "push-it-d", Event{Kind: EventRunCompleted}); err != nil || sent != 1 {
		t.Fatalf("sent %d, err %v", sent, err)
	}
	if got := p.tokens(); !reflect.DeepEqual(got, []string{"owner"}) {
		t.Fatalf("a removed member's phone was notified: %v", got)
	}
}

func TestNotifyDeliversInTheBackground(t *testing.T) {
	f := setup(t)
	ann := f.user("push-it-ann4")
	f.workspace("push-it-e", ann)
	f.register("push-it-e", Device{UserID: ann, Platform: PlatformIOS, Token: "phone", Events: []string{EventDraftReview}})
	p := &fakeProvider{}
	n := New(f.pool, map[string]Provider{PlatformIOS: p}, nil)
	n.Notify("push-it-e", Event{Kind: EventDraftReview, Path: "/outreach?draft=d1"})
	n.Notify("push-it-e", Event{Kind: EventRunCompleted, Path: "/agents/j"}) // not subscribed
	cctx, cancel := context.WithTimeout(f.ctx, 15*time.Second)
	defer cancel()
	n.Close(cctx) // drains the queue
	if got := p.tokens(); !reflect.DeepEqual(got, []string{"phone"}) {
		t.Fatalf("sends after drain: %v", got)
	}
}

func TestUpsertMovesATokenToItsNewAccountAndCapsDevices(t *testing.T) {
	f := setup(t)
	ann, bob := f.user("push-it-ann5"), f.user("push-it-bob5")
	f.workspace("push-it-f", ann, bob)
	first := f.register("push-it-f", Device{UserID: ann, Platform: PlatformAndroid, Token: "shared-phone", Events: Events})
	second := f.register("push-it-f", Device{UserID: bob, Platform: PlatformAndroid, Token: "shared-phone", Events: []string{EventRunFailed}, ShowDetails: true})
	if first.ID != second.ID {
		t.Fatalf("a second row for the same token: %s %s", first.ID, second.ID)
	}
	var owner int32
	var events []string
	var details bool
	if err := tenancy.InWorkspace(f.ctx, f.pool, "push-it-f", func(tx pgx.Tx) error {
		return tx.QueryRow(f.ctx, `SELECT user_id, events, show_details FROM push_devices WHERE token = 'shared-phone'`).Scan(&owner, &events, &details)
	}); err != nil {
		t.Fatal(err)
	}
	if owner != bob || !reflect.DeepEqual(events, []string{EventRunFailed}) || !details {
		t.Fatalf("row after hand-over: user %d events %v details %v", owner, events, details)
	}

	for i := 0; i < MaxDevicesPerUser+3; i++ {
		f.register("push-it-f", Device{UserID: ann, Platform: PlatformIOS, Token: fmt.Sprintf("ann-%02d", i), Events: Events})
	}
	got := f.tokensIn("push-it-f")
	if len(got) != MaxDevicesPerUser+1 { // ann's cap plus bob's phone
		t.Fatalf("%d devices after %d registrations: %v", len(got), MaxDevicesPerUser+3, got)
	}
	if got[len(got)-1] != "shared-phone" || got[len(got)-2] != fmt.Sprintf("ann-%02d", MaxDevicesPerUser+2) {
		t.Fatalf("the newest registration or another user's device was dropped: %v", got)
	}

	// Row-level security: another workspace's transaction sees none of these rows.
	f.workspace("push-it-g", ann)
	if got := f.tokensIn("push-it-g"); len(got) != 0 {
		t.Fatalf("devices visible across workspaces: %v", got)
	}
	// And an insert for a workspace other than the transaction's is refused by the policy.
	err := tenancy.InWorkspace(f.ctx, f.pool, "push-it-g", func(tx pgx.Tx) error {
		_, err := Upsert(f.ctx, tx, "push-it-f", Device{UserID: ann, Platform: PlatformIOS, Token: "smuggled"})
		return err
	})
	if err == nil {
		t.Fatal("a row for another workspace was written")
	}
}

// A phone that was signed out, revoked or left to expire is told nothing, even when it never unregistered.
func TestDeliverSkipsDevicesWhoseSessionHasEnded(t *testing.T) {
	f := setup(t)
	ann := f.user("push-it-ann6")
	f.workspace("push-it-g", ann)
	session := func(id, expires, revoked string) {
		t.Helper()
		if _, err := f.pool.Exec(f.ctx, `INSERT INTO auth_sessions (id, user_id, expires_at, revoked_at)
			VALUES ($1, $2, now() + $3::interval, CASE WHEN $4 = '' THEN NULL ELSE now() END)`, id, ann, expires, revoked); err != nil {
			t.Fatal(err)
		}
	}
	session("push-it-live", "1 day", "")
	session("push-it-revoked", "1 day", "revoked")
	session("push-it-expired", "-1 minute", "")
	for token, sid := range map[string]string{"live": "push-it-live", "revoked": "push-it-revoked", "expired": "push-it-expired", "unbound": ""} {
		f.register("push-it-g", Device{UserID: ann, Platform: PlatformAndroid, Token: token, SessionID: sid, Events: Events})
	}
	p := &fakeProvider{}
	n := New(f.pool, map[string]Provider{PlatformAndroid: p}, nil)
	defer n.Close(f.ctx)
	if sent, err := n.Deliver(f.ctx, "push-it-g", Event{Kind: EventRunCompleted}); err != nil || sent != 2 {
		t.Fatalf("sent %d, err %v", sent, err)
	}
	if got := p.tokens(); !reflect.DeepEqual(got, []string{"live", "unbound"}) {
		t.Fatalf("sends: %v", got)
	}
}
