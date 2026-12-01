package auth

import (
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

var sessSigner = Signer{Secret: []byte("test-only-secret"), AccessTTL: time.Minute, RefreshTTL: time.Hour}

func TestSessionTokensCarrySessionAndGeneration(t *testing.T) {
	acc, err := sessSigner.SessionAccess("alice", []string{"pwd"}, "", "sess-1")
	if err != nil {
		t.Fatal(err)
	}
	c, err := sessSigner.ParseAccess(acc)
	if err != nil || c.SessionID != "sess-1" || c.Gen != 0 || c.Workspace != "" || c.Sub != "alice" {
		t.Fatalf("access: %+v %v", c, err)
	}
	ref, err := sessSigner.SessionRefresh("alice", []string{"sso"}, "ws-1", "sess-1", 7)
	if err != nil {
		t.Fatal(err)
	}
	c, err = sessSigner.ParseAny(ref)
	if err != nil || c.Type != "refresh" || c.SessionID != "sess-1" || c.Gen != 7 || c.Workspace != "ws-1" {
		t.Fatalf("refresh: %+v %v", c, err)
	}
	if _, err := sessSigner.ParseAccess(ref); err == nil {
		t.Fatal("a session refresh token passed as an access token")
	}
}

func TestTokensWithoutSessionStayUnbound(t *testing.T) {
	tok, _ := sessSigner.Refresh("alice", []string{"pwd"})
	c, err := sessSigner.ParseAny(tok)
	if err != nil || c.SessionID != "" || c.Gen != 0 {
		t.Fatalf("%+v %v", c, err)
	}
}

// A session or generation claim of the wrong shape must not read as "no session": it fails closed.
func TestMalformedSessionClaimsAreRefused(t *testing.T) {
	for name, extra := range map[string]jwt.MapClaims{
		"empty sid":       {"sid": ""},
		"numeric sid":     {"sid": 5},
		"null sid":        {"sid": nil},
		"zero gen":        {"sid": "s", "gen": 0},
		"negative gen":    {"sid": "s", "gen": -1},
		"fractional gen":  {"sid": "s", "gen": 1.5},
		"string gen":      {"sid": "s", "gen": "2"},
		"overflowing gen": {"sid": "s", "gen": 1 << 40},
	} {
		mc := jwt.MapClaims{"sub": "alice", "type": "refresh", "exp": time.Now().Add(time.Hour).Unix()}
		for k, v := range extra {
			mc[k] = v
		}
		tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, mc).SignedString(sessSigner.Secret)
		if err != nil {
			t.Fatal(err)
		}
		if c, err := sessSigner.ParseAny(tok); err == nil {
			t.Errorf("%s: accepted as %+v", name, c)
		}
	}
}
