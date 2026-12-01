//go:build integration

package api

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/contract"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/identity"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/testpg"
)

// Pairing a phone over HTTP. Fixtures under testdata/contract/pairing are recorded from these handlers
// (CONTRACT_RECORD=1), like sessions/.

const jsonCT = "application/json"

type pairingView struct {
	ID               string  `json:"id"`
	Status           string  `json:"status"`
	Code             string  `json:"code"`
	DeviceLabel      string  `json:"device_label"`
	Platform         string  `json:"platform"`
	VerificationCode *string `json:"verification_code"`
	ExpiresAt        string  `json:"expires_at"`
	PollInterval     int     `json:"poll_interval"`
}

type claimView struct {
	ClaimToken       string `json:"claim_token"`
	VerificationCode string `json:"verification_code"`
	ExpiresAt        string `json:"expires_at"`
}

func decode[T any](t *testing.T, rec *httptest.ResponseRecorder, want int) T {
	t.Helper()
	var v T
	if rec.Code != want || json.Unmarshal(rec.Body.Bytes(), &v) != nil {
		t.Fatalf("got %d %s, want %d", rec.Code, rec.Body.String(), want)
	}
	return v
}

func (e sessEnv) startPairing(t *testing.T, access string) pairingView {
	t.Helper()
	rec, _ := e.do("POST", "/auth/pairing", "", "", withToken(access))
	return decode[pairingView](t, rec, 201)
}

func (e sessEnv) claimPairing(t *testing.T, code, label, platform string) claimView {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"code": code, "device_label": label, "device_platform": platform})
	rec, _ := e.do("POST", "/auth/pairing/claim", jsonCT, string(body), nil)
	return decode[claimView](t, rec, 200)
}

func (e sessEnv) redeem(claimToken string) *httptest.ResponseRecorder {
	rec, _ := e.do("POST", "/auth/pairing/redeem", jsonCT, `{"claim_token":"`+claimToken+`"}`, nil)
	return rec
}

func (e sessEnv) pairingStatus(t *testing.T, access, id string) pairingView {
	t.Helper()
	rec, _ := e.do("GET", "/auth/pairing/"+id, "", "", withToken(access))
	return decode[pairingView](t, rec, 200)
}

func TestPairingRoutesMatchFixtures(t *testing.T) {
	e := newSessEnv(t, time.Minute)
	e.seedPW(t, "alice", "alice-pass-1", true)
	e.seedPW(t, "bob", "bob-pass-1", true)
	desk := e.signIn(t, "alice", "alice-pass-1", "Chrome on Windows", "web")
	bob := e.signIn(t, "bob", "bob-pass-1")
	var id string
	e.recordedPath = func(p string) string {
		if id == "" {
			return p
		}
		return strings.ReplaceAll(p, id, "{pairing_id}")
	}
	in := func(name, method, path, ctype, body string, hdr map[string]string, opts ...contract.Option) contract.Resp {
		t.Helper()
		return e.checkIn(t, "pairing", name, method, path, ctype, body, hdr, opts...)
	}
	generated := contract.IgnoreShapeOf("$.id", "$.expires_at", "$.code", "$.verification_code", "$.claim_token")

	in("create_no_token", "POST", "/auth/pairing", "", "", nil)
	created := in("create_201", "POST", "/auth/pairing", "", "", withToken(desk.access), generated)
	var p pairingView
	if err := json.Unmarshal(created.Body, &p); err != nil || p.ID == "" || len(p.Code) != identity.PairingCodeLen {
		t.Fatalf("create: %s", created.Body)
	}
	id = p.ID
	in("get_pending", "GET", "/auth/pairing/"+id, "", "", withToken(desk.access), generated)
	in("get_other_user_404", "GET", "/auth/pairing/"+id, "", "", withToken(bob.access))
	in("approve_before_claim_409", "POST", "/auth/pairing/"+id+"/approve", "", "", withToken(desk.access))
	in("claim_unknown_code_404", "POST", "/auth/pairing/claim", jsonCT, `{"code":"0000-0000-0000"}`, nil)
	in("redeem_unknown_404", "POST", "/auth/pairing/redeem", jsonCT, `{"claim_token":"nope"}`, nil)

	claimBody := `{"code":"` + p.Code + `","device_label":"Pixel 9","device_platform":"android"}`
	claimed := in("claim_ok", "POST", "/auth/pairing/claim", jsonCT, claimBody, nil, generated)
	var c claimView
	if err := json.Unmarshal(claimed.Body, &c); err != nil || c.ClaimToken == "" {
		t.Fatalf("claim: %s", claimed.Body)
	}
	in("claim_again_409", "POST", "/auth/pairing/claim", jsonCT, claimBody, nil)
	redeemBody := `{"claim_token":"` + c.ClaimToken + `"}`
	in("redeem_waiting_202", "POST", "/auth/pairing/redeem", jsonCT, redeemBody, nil)
	in("get_claimed", "GET", "/auth/pairing/"+id, "", "", withToken(desk.access), generated)
	in("approve_other_user_404", "POST", "/auth/pairing/"+id+"/approve", "", "", withToken(bob.access))
	in("approve_ok", "POST", "/auth/pairing/"+id+"/approve", "", "", withToken(desk.access), generated)
	in("redeem_ok", "POST", "/auth/pairing/redeem", jsonCT, redeemBody, nil, contract.IgnoreShapeOf("$.access_token", "$.refresh_token"))
	in("redeem_again_409", "POST", "/auth/pairing/redeem", jsonCT, redeemBody, nil)
	in("get_used", "GET", "/auth/pairing/"+id, "", "", withToken(desk.access), generated)
	in("deny_after_use_409", "POST", "/auth/pairing/"+id+"/deny", "", "", withToken(desk.access))

	// A second challenge, denied; a third, expired.
	p2 := e.startPairing(t, desk.access)
	c2 := e.claimPairing(t, p2.Code, "Unknown phone", "android")
	id = p2.ID
	in("deny_ok", "POST", "/auth/pairing/"+id+"/deny", "", "", withToken(desk.access), generated)
	in("redeem_denied_403", "POST", "/auth/pairing/redeem", jsonCT, `{"claim_token":"`+c2.ClaimToken+`"}`, nil)
	p3 := e.startPairing(t, desk.access)
	e.exec(`UPDATE auth_pairings SET expires_at = now() - interval '1 second' WHERE id = $1`, p3.ID)
	id = p3.ID
	in("claim_expired_410", "POST", "/auth/pairing/claim", jsonCT, `{"code":"`+p3.Code+`"}`, nil)
	in("get_expired", "GET", "/auth/pairing/"+id, "", "", withToken(desk.access), generated)
	if os.Getenv("CONTRACT_RECORD") == "1" {
		t.Log("pairing fixtures recorded")
	}
}

func TestPairingSignsThePhoneInAsTheApprover(t *testing.T) {
	e := newSessEnv(t, time.Minute)
	e.seedPW(t, "pair-http", "pw-1", true)
	desk := e.signIn(t, "pair-http", "pw-1", "Chrome on Windows", "web")

	p := e.startPairing(t, desk.access)
	if p.Status != "pending" || p.VerificationCode != nil || p.PollInterval < 1 || p.DeviceLabel != "" {
		t.Fatalf("created: %+v", p)
	}
	if left := time.Until(mustTime(t, p.ExpiresAt)); left < 4*time.Minute || left > 5*time.Minute+5*time.Second {
		t.Fatalf("code lifetime: %v", left)
	}
	c := e.claimPairing(t, strings.ToLower(p.Code[:4]+" "+p.Code[4:8]+"-"+p.Code[8:]), "Pixel 9", "android")
	if rec := e.redeem(c.ClaimToken); rec.Code != 202 || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("redeem before approval: %d %s", rec.Code, rec.Body.String())
	}
	st := e.pairingStatus(t, desk.access, p.ID)
	if st.Status != "claimed" || st.DeviceLabel != "Pixel 9" || st.Platform != "android" || st.VerificationCode == nil || *st.VerificationCode != c.VerificationCode {
		t.Fatalf("claimed view: %+v (phone shows %s)", st, c.VerificationCode)
	}
	if rec, _ := e.do("POST", "/auth/pairing/"+p.ID+"/approve", "", "", withToken(desk.access)); rec.Code != 200 {
		t.Fatalf("approve: %d %s", rec.Code, rec.Body.String())
	}
	rec := e.redeem(c.ClaimToken)
	var tok map[string]string
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &tok) != nil || tok["token_type"] != "bearer" || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("redeem: %d %s", rec.Code, rec.Body.String())
	}
	// The phone is the same user, in a session of its own.
	claims, err := testSigner.ParseAccess(tok["access_token"])
	if err != nil || claims.Sub != "pair-http" || claims.SessionID == "" || claims.SessionID == sessionID(t, desk.access) || claims.Workspace != "" {
		t.Fatalf("paired access token: %+v %v", claims, err)
	}
	if e.status("GET", "/auth/me", withToken(tok["access_token"])) != 200 {
		t.Fatal("paired access token refused")
	}
	if next, code := e.renew(t, tok["refresh_token"]); code != 200 || e.status("GET", "/auth/me", withToken(next.access)) != 200 {
		t.Fatalf("paired refresh token: %d", code)
	}
	list := e.sessions(t, desk.access)
	var phone *listedSession
	for i := range list {
		if list[i].ID == claims.SessionID {
			phone = &list[i]
		}
	}
	if len(list) != 2 || phone == nil || phone.DeviceLabel != "Pixel 9" || phone.Platform != "android" || phone.AuthMethod != "pairing" || phone.Current {
		t.Fatalf("devices after pairing: %+v", list)
	}
	// Everything about the challenge is spent.
	if rec := e.redeem(c.ClaimToken); rec.Code != 409 {
		t.Fatalf("second redeem: %d", rec.Code)
	}
	if rec, _ := e.do("POST", "/auth/pairing/claim", jsonCT, `{"code":"`+p.Code+`"}`, nil); rec.Code != 409 {
		t.Fatalf("second claim: %d", rec.Code)
	}
	if got := e.pairingStatus(t, desk.access, p.ID); got.Status != "used" || got.VerificationCode != nil {
		t.Fatalf("used view: %+v", got)
	}
	// The desktop revokes the phone like any other device.
	if code := e.status("DELETE", "/auth/sessions/"+claims.SessionID, withToken(desk.access)); code != 204 {
		t.Fatalf("revoke the paired phone: %d", code)
	}
	if e.status("GET", "/auth/me", withToken(tok["access_token"])) != 401 {
		t.Fatal("revoked paired phone still signed in")
	}
}

func mustTime(t *testing.T, s string) time.Time {
	t.Helper()
	v, err := time.Parse(time.RFC3339, s)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// The phone gets nothing without approval, and nothing after a denial or once the approver has signed out.
func TestPairingGrantsNothingWithoutAStandingApproval(t *testing.T) {
	e := newSessEnv(t, time.Minute)
	e.seedPW(t, "pair-noapprove", "pw-1", true)
	desk, observer := e.signIn(t, "pair-noapprove", "pw-1"), e.signIn(t, "pair-noapprove", "pw-1")

	p := e.startPairing(t, desk.access)
	c := e.claimPairing(t, p.Code, "Stranger", "android")
	for range 3 {
		if rec := e.redeem(c.ClaimToken); rec.Code != 202 || strings.Contains(rec.Body.String(), "token\"") {
			t.Fatalf("unapproved redeem: %d %s", rec.Code, rec.Body.String())
		}
	}
	if rec, _ := e.do("POST", "/auth/pairing/"+p.ID+"/deny", "", "", withToken(desk.access)); rec.Code != 200 {
		t.Fatalf("deny: %d", rec.Code)
	}
	if rec := e.redeem(c.ClaimToken); rec.Code != 403 {
		t.Fatalf("redeem after deny: %d", rec.Code)
	}
	if rec, _ := e.do("POST", "/auth/pairing/"+p.ID+"/approve", "", "", withToken(desk.access)); rec.Code != 409 {
		t.Fatalf("approve after deny: %d", rec.Code)
	}

	// Approved, then the approver signs out before the phone collects.
	p = e.startPairing(t, desk.access)
	c = e.claimPairing(t, p.Code, "Phone", "ios")
	if rec, _ := e.do("POST", "/auth/pairing/"+p.ID+"/approve", "", "", withToken(desk.access)); rec.Code != 200 {
		t.Fatalf("approve: %d", rec.Code)
	}
	if rec, _ := e.do("POST", "/auth/logout", "", "", withToken(desk.access)); rec.Code != 204 {
		t.Fatalf("logout: %d", rec.Code)
	}
	if rec := e.redeem(c.ClaimToken); rec.Code != 403 {
		t.Fatalf("redeem after the approver signed out: %d %s", rec.Code, rec.Body.String())
	}
	// Neither attempt left a session behind: only the observer is still signed in.
	if list := e.sessions(t, observer.access); len(list) != 1 || !list[0].Current {
		t.Fatalf("sessions after refused pairings: %+v", list)
	}
}

func TestPairingIsBoundToTheCreatingSession(t *testing.T) {
	e := newSessEnv(t, time.Minute)
	e.seedPW(t, "pair-bound-a", "pw-1", true)
	e.seedPW(t, "pair-bound-b", "pw-1", true)
	desk, sameUser, other := e.signIn(t, "pair-bound-a", "pw-1"), e.signIn(t, "pair-bound-a", "pw-1"), e.signIn(t, "pair-bound-b", "pw-1")
	p := e.startPairing(t, desk.access)
	c := e.claimPairing(t, p.Code, "Phone", "ios")
	for name, tok := range map[string]string{"another user": other.access, "another session of the same user": sameUser.access} {
		for _, route := range []struct{ method, path string }{
			{"GET", "/auth/pairing/" + p.ID}, {"POST", "/auth/pairing/" + p.ID + "/approve"}, {"POST", "/auth/pairing/" + p.ID + "/deny"},
		} {
			rec, _ := e.do(route.method, route.path, "", "", withToken(tok))
			if rec.Code != 404 || rec.Body.String() != `{"detail":"Pairing not found"}` {
				t.Errorf("%s %s %s: %d %s", name, route.method, route.path, rec.Code, rec.Body.String())
			}
		}
	}
	for _, route := range []struct{ method, path string }{
		{"POST", "/auth/pairing"}, {"GET", "/auth/pairing/" + p.ID}, {"POST", "/auth/pairing/" + p.ID + "/approve"}, {"POST", "/auth/pairing/" + p.ID + "/deny"},
	} {
		if rec, _ := e.do(route.method, route.path, "", "", nil); rec.Code != 401 {
			t.Errorf("unauthenticated %s %s: %d", route.method, route.path, rec.Code)
		}
	}
	if rec := e.redeem(c.ClaimToken); rec.Code != 202 {
		t.Fatalf("challenge disturbed: %d", rec.Code)
	}
	// A token from before device sessions cannot pair: there is no session to approve with or inherit from.
	legacy, _ := testSigner.Access("pair-bound-a", []string{"pwd"})
	if rec, _ := e.do("POST", "/auth/pairing", "", "", withToken(legacy)); rec.Code != 403 {
		t.Fatalf("pairing from a session-less token: %d %s", rec.Code, rec.Body.String())
	}
	// A phone that paired can itself only see its own challenges, like any session.
	if rec, _ := e.do("POST", "/auth/pairing/"+p.ID+"/approve", "", "", withToken(desk.access)); rec.Code != 200 {
		t.Fatal(rec.Code)
	}
	var tok map[string]string
	_ = json.Unmarshal(e.redeem(c.ClaimToken).Body.Bytes(), &tok)
	if rec, _ := e.do("GET", "/auth/pairing/"+p.ID, "", "", withToken(tok["access_token"])); rec.Code != 404 {
		t.Fatalf("paired phone reads the challenge that paired it: %d", rec.Code)
	}
}

// A phone paired from an SSO session is confined to that workspace exactly as the approver is.
func TestPairingFromAnSSOSessionKeepsItsScope(t *testing.T) {
	e := newSessEnv(t, time.Minute)
	e.seedPW(t, "pair-sso", "pw-1", true)
	u, _ := e.st.ByUsername(context.Background(), "pair-sso")
	ws := "ws-pair-http"
	e.exec(`INSERT INTO workspaces (id, name, slug) VALUES ($1::varchar, $1::text, $1::text) ON CONFLICT DO NOTHING`, ws)
	t.Cleanup(func() { e.exec(`DELETE FROM workspaces WHERE id = $1`, ws) })
	s, err := e.st.CreateSession(context.Background(), identity.NewSession{UserID: u.ID, Workspace: ws, AuthMethod: "sso", TTL: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	sso, _ := testSigner.SessionAccess("pair-sso", []string{"sso"}, ws, s.ID)
	p := e.startPairing(t, sso)
	c := e.claimPairing(t, p.Code, "Phone", "ios")
	if rec, _ := e.do("POST", "/auth/pairing/"+p.ID+"/approve", "", "", withToken(sso)); rec.Code != 200 {
		t.Fatalf("approve: %d %s", rec.Code, rec.Body.String())
	}
	var tok map[string]string
	if rec := e.redeem(c.ClaimToken); rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &tok) != nil {
		t.Fatalf("redeem: %d", rec.Code)
	}
	for _, k := range []string{"access_token", "refresh_token"} {
		claims, err := testSigner.ParseAny(tok[k])
		if err != nil || claims.Workspace != ws || len(claims.AMR) != 1 || claims.AMR[0] != "sso" {
			t.Fatalf("%s: %+v %v", k, claims, err)
		}
	}
	// The scope is enforced on the paired token as on any scoped token.
	rec, _ := e.do("GET", "/auth/me", "", "", map[string]string{"Authorization": "Bearer " + tok["access_token"], "X-Workspace-Id": "another-workspace"})
	if rec.Code != 403 {
		t.Fatalf("paired SSO token in another workspace: %d %s", rec.Code, rec.Body.String())
	}
}

func TestPairingBodiesAreForgiving(t *testing.T) {
	e := newSessEnv(t, 0)
	for _, body := range []string{``, `not json`, `[]`, `{}`, `{"code":5}`, `{"code":null}`, `{"code":"` + strings.Repeat("A", 5000) + `"}`} {
		if rec, _ := e.do("POST", "/auth/pairing/claim", jsonCT, body, nil); rec.Code != 404 {
			t.Errorf("claim %.30q: %d %s", body, rec.Code, rec.Body.String())
		}
		if rec, _ := e.do("POST", "/auth/pairing/redeem", jsonCT, strings.Replace(body, "code", "claim_token", 1), nil); rec.Code != 404 {
			t.Errorf("redeem %.30q: %d %s", body, rec.Code, rec.Body.String())
		}
	}
}

func newLimitedPairingEnv(t *testing.T) sessEnv {
	t.Helper()
	pool := testpg.NewAppPool(t, 4)
	st := identity.NewStore(pool)
	r := httpx.NewRouter()
	RegisterAuth(r, Deps{Pool: pool, Signer: testSigner, Identity: st, Limiter: frozenLimiter(), Config: config.APIConfig{RefreshReuseGrace: time.Minute}})
	return sessEnv{env: env{h: r.Handler(), st: st, pool: pool}}
}

// Guessing codes is throttled per client address, and a user cannot mint codes without bound.
func TestPairingIsRateLimited(t *testing.T) {
	e := newLimitedPairingEnv(t)
	e.seedPW(t, "pair-rl", "pw-1", true)
	rec := postFrom(e.env, "/auth/token", formCT, form("username", "pair-rl", "password", "pw-1"), "198.51.100.1:1")
	var tok map[string]string
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &tok) != nil {
		t.Fatalf("sign in: %d", rec.Code)
	}
	guess := func(remote string) *httptest.ResponseRecorder {
		return postFrom(e.env, "/auth/pairing/claim", jsonCT, `{"code":"0000-0000-0000"}`, remote)
	}
	for i := range 10 {
		if rec := guess("203.0.113.7:1"); rec.Code != 404 {
			t.Fatalf("guess %d: %d", i, rec.Code)
		}
	}
	want429(t, guess("203.0.113.7:9"), "claim per address")
	if rec := guess("203.0.113.8:1"); rec.Code != 404 {
		t.Fatalf("another address: %d", rec.Code)
	}
	create := func(remote string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "/auth/pairing", nil)
		req.Header.Set("Authorization", "Bearer "+tok["access_token"])
		req.RemoteAddr = remote
		rec := httptest.NewRecorder()
		e.h.ServeHTTP(rec, req)
		return rec
	}
	for i := range 10 {
		// From a different address each time: the limit is the user's.
		if rec := create("198.51.100." + strconv.Itoa(10+i) + ":1"); rec.Code != 201 {
			t.Fatalf("create %d: %d %s", i, rec.Code, rec.Body.String())
		}
	}
	want429(t, create("198.51.100.99:1"), "create per user")
}
