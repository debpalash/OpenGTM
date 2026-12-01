//go:build integration

package api

import (
	"context"
	"encoding/json"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/identity"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/push"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/tenancy"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/testpg"
)

// A paired phone is an ordinary device session: revoking it from another device, or signing it out, refuses its
// tokens and stops its notifications. Once issued it does not depend on the session that approved it.
func TestPairedSessionEndsLikeAnyDeviceSession(t *testing.T) {
	const ws = "pair-push-ws"
	pool := testpg.NewAppPool(t, 6)
	st := identity.NewStore(pool)
	notifier := push.New(pool, map[string]push.Provider{push.PlatformAndroid: &recordingProvider{}}, nil)
	t.Cleanup(func() { notifier.Close(context.Background()) })
	r := httpx.NewRouter()
	d := Deps{Pool: pool, Signer: testSigner, Identity: st, Push: notifier}
	RegisterAuth(r, d)
	RegisterPush(r, d)
	base := env{h: r.Handler(), st: st, pool: pool}
	e := sessEnv{env: base}
	spaces := mcpEnv{env: base, pool: pool}
	e.seedPW(t, "pair-push", "pw-1", true)
	user := spaces.mustUserByName(t, "pair-push")
	spaces.workspace(t, ws, user.ID)
	spaces.member(t, ws, user.ID, "admin")
	t.Cleanup(func() { pushEnv{mcpEnv: spaces}.wipe(ws) })
	desk := e.signIn(t, "pair-push", "pw-1", "Chrome on Windows", "web")

	inSpace := func(access string) map[string]string {
		h := withToken(access)
		h["X-Workspace-Id"] = ws
		return h
	}
	pair := func(label, device string) tokens {
		t.Helper()
		p := e.startPairing(t, desk.access)
		c := e.claimPairing(t, p.Code, label, "android")
		if rec, _ := e.do("POST", "/auth/pairing/"+p.ID+"/approve", "", "", withToken(desk.access)); rec.Code != 200 {
			t.Fatalf("approve: %d %s", rec.Code, rec.Body.String())
		}
		rec := e.redeem(c.ClaimToken)
		var m map[string]string
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &m) != nil {
			t.Fatalf("redeem: %d %s", rec.Code, rec.Body.String())
		}
		body := `{"platform":"android","token":"` + device + `","origin":"https://gtm.example.org","events":["` + push.EventRunCompleted + `"]}`
		if rec, _ := e.do("PUT", "/api/push/devices", jsonCT, body, inSpace(m["access_token"])); rec.Code != 200 {
			t.Fatalf("register %s: %d %s", device, rec.Code, rec.Body.String())
		}
		return tokens{m["access_token"], m["refresh_token"]}
	}
	notified := func() []string {
		t.Helper()
		ctx := context.Background()
		got := []string{}
		if err := tenancy.InWorkspace(ctx, pool, ws, func(tx pgx.Tx) error {
			devices, err := push.Subscribed(ctx, tx, ws, push.EventRunCompleted)
			for _, device := range devices {
				got = append(got, device.Token)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		slices.Sort(got)
		return got
	}

	lost, kept := pair("Lost phone", "fcm-lost"), pair("Kept phone", "fcm-kept")
	if got := notified(); !slices.Equal(got, []string{"fcm-kept", "fcm-lost"}) {
		t.Fatalf("notified after pairing: %v", got)
	}

	// Revoked from the computer's devices list.
	if code := e.status("DELETE", "/auth/sessions/"+sessionID(t, lost.access), withToken(desk.access)); code != 204 {
		t.Fatalf("revoke: %d", code)
	}
	if got := notified(); !slices.Equal(got, []string{"fcm-kept"}) {
		t.Fatalf("notified after revocation: %v", got)
	}
	if code := e.status("GET", "/api/push/config", inSpace(lost.access)); code != 401 {
		t.Fatalf("revoked access token: %d", code)
	}
	if _, code := e.renew(t, lost.refresh); code != 401 {
		t.Fatalf("revoked refresh token: %d", code)
	}

	// The computer signing out does not take the phone it paired with it.
	if code := e.status("POST", "/auth/logout", withToken(desk.access)); code != 204 {
		t.Fatalf("computer sign-out: %d", code)
	}
	if got := notified(); !slices.Equal(got, []string{"fcm-kept"}) || e.status("GET", "/auth/me", withToken(kept.access)) != 200 {
		t.Fatalf("paired phone after the computer signed out: %v", got)
	}

	// Signed out on the phone, even if it could not unregister first.
	if rec, _ := e.do("POST", "/auth/logout", jsonCT, `{"refresh_token":"`+kept.refresh+`"}`, nil); rec.Code != 204 {
		t.Fatalf("phone sign-out: %d", rec.Code)
	}
	if got := notified(); len(got) != 0 {
		t.Fatalf("notified after sign-out: %v", got)
	}
	if code := e.status("GET", "/auth/me", withToken(kept.access)); code != 401 {
		t.Fatalf("signed-out access token: %d", code)
	}
}
