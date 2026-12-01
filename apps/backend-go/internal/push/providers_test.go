package push

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// The providers are checked against local stand-ins for Google and Apple: each test asserts the exact
// request the sender makes. Real delivery needs the operator's Firebase project and APNs key.

var testNow = time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)

type seenRequest struct {
	Method, Path, Proto string
	Header              http.Header
	Body                []byte
}

type stub struct {
	mu   sync.Mutex
	seen []seenRequest
	// respond picks the answer for the nth request (0-based) to a path.
	respond func(r seenRequest) (int, string)
}

func (s *stub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	req := seenRequest{Method: r.Method, Path: r.URL.Path, Proto: r.Proto, Header: r.Header.Clone(), Body: body}
	s.mu.Lock()
	s.seen = append(s.seen, req)
	s.mu.Unlock()
	status, out := s.respond(req)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, out)
}

func (s *stub) at(path string) []seenRequest {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []seenRequest
	for _, r := range s.seen {
		if r.Path == path {
			out = append(out, r)
		}
	}
	return out
}

func jsonEqual(t *testing.T, got []byte, want string) {
	t.Helper()
	var g, w any
	if err := json.Unmarshal(got, &g); err != nil {
		t.Fatalf("request body is not JSON: %v\n%s", err, got)
	}
	if err := json.Unmarshal([]byte(want), &w); err != nil {
		t.Fatalf("bad expectation: %v", err)
	}
	if !reflect.DeepEqual(g, w) {
		t.Fatalf("request body\n got: %s\nwant: %s", got, want)
	}
}

var runMessage = Message{
	Token: "device-token-1", Title: "OpenGTM", Body: "A run finished.", CollapseKey: "run:abc123",
	Data: map[string]string{"event": "run.completed", "path": "/agents/abc123", "workspace": "ws-1", "server": "https://gtm.example.org"},
}

func newFCM(t *testing.T, s *stub) (*FCM, *rsa.PrivateKey, *httptest.Server) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(s)
	t.Cleanup(srv.Close)
	return &FCM{ProjectID: "opengtm-test", ClientEmail: "push@opengtm-test.iam.gserviceaccount.com",
		TokenURI: srv.URL + "/token", Key: key, BaseURL: srv.URL, HTTP: srv.Client(), Now: func() time.Time { return testNow }}, key, srv
}

func fcmOK(r seenRequest) (int, string) {
	if r.Path == "/token" {
		return 200, `{"access_token":"ya29.test-access","expires_in":3600,"token_type":"Bearer"}`
	}
	return 200, `{"name":"projects/opengtm-test/messages/1"}`
}

func TestFCMSendsTheServiceAccountGrantThenTheV1Message(t *testing.T) {
	s := &stub{respond: fcmOK}
	f, key, srv := newFCM(t, s)
	if err := f.Send(context.Background(), runMessage); err != nil {
		t.Fatal(err)
	}

	tokens := s.at("/token")
	if len(tokens) != 1 {
		t.Fatalf("token exchanges: %d", len(tokens))
	}
	tr := tokens[0]
	if tr.Method != "POST" || tr.Header.Get("Content-Type") != "application/x-www-form-urlencoded" {
		t.Fatalf("token request: %s %q", tr.Method, tr.Header.Get("Content-Type"))
	}
	form, err := url.ParseQuery(string(tr.Body))
	if err != nil || len(form) != 2 || form.Get("grant_type") != "urn:ietf:params:oauth:grant-type:jwt-bearer" {
		t.Fatalf("token form: %v %v", form, err)
	}
	claims := jwt.MapClaims{}
	parsed, err := jwt.ParseWithClaims(form.Get("assertion"), claims, func(*jwt.Token) (any, error) { return &key.PublicKey, nil },
		jwt.WithValidMethods([]string{"RS256"}), jwt.WithTimeFunc(func() time.Time { return testNow }))
	if err != nil || !parsed.Valid {
		t.Fatalf("assertion does not verify with the service-account key: %v", err)
	}
	want := jwt.MapClaims{
		"iss": "push@opengtm-test.iam.gserviceaccount.com", "scope": "https://www.googleapis.com/auth/firebase.messaging",
		"aud": srv.URL + "/token", "iat": float64(testNow.Unix()), "exp": float64(testNow.Add(time.Hour).Unix()),
	}
	if !reflect.DeepEqual(claims, want) {
		t.Fatalf("assertion claims\n got: %v\nwant: %v", claims, want)
	}

	sends := s.at("/v1/projects/opengtm-test/messages:send")
	if len(sends) != 1 {
		t.Fatalf("sends: %d (%v)", len(sends), s.seen)
	}
	sr := sends[0]
	if sr.Method != "POST" || sr.Header.Get("Authorization") != "Bearer ya29.test-access" ||
		sr.Header.Get("Content-Type") != "application/json; charset=utf-8" {
		t.Fatalf("send request: %s auth=%q type=%q", sr.Method, sr.Header.Get("Authorization"), sr.Header.Get("Content-Type"))
	}
	jsonEqual(t, sr.Body, `{"message":{
		"token":"device-token-1",
		"notification":{"title":"OpenGTM","body":"A run finished."},
		"data":{"event":"run.completed","path":"/agents/abc123","workspace":"ws-1","server":"https://gtm.example.org"},
		"android":{"collapse_key":"run:abc123","ttl":"86400s","priority":"HIGH","notification":{"channel_id":"opengtm-activity"}}
	}}`)
}

func TestFCMReusesTheAccessTokenUntilItIsAboutToExpire(t *testing.T) {
	s := &stub{respond: fcmOK}
	f, _, _ := newFCM(t, s)
	now := testNow
	f.Now = func() time.Time { return now }
	for i := 0; i < 3; i++ {
		if err := f.Send(context.Background(), runMessage); err != nil {
			t.Fatal(err)
		}
	}
	if n := len(s.at("/token")); n != 1 {
		t.Fatalf("token exchanges for three sends: %d", n)
	}
	now = testNow.Add(59*time.Minute + 30*time.Second)
	if err := f.Send(context.Background(), runMessage); err != nil {
		t.Fatal(err)
	}
	if n := len(s.at("/token")); n != 2 {
		t.Fatalf("token exchanges after expiry: %d", n)
	}
}

func TestFCMErrors(t *testing.T) {
	for _, tc := range []struct {
		name         string
		status       int
		body         string
		unregistered bool
	}{
		{"unregistered token", 404, `{"error":{"code":404,"status":"NOT_FOUND","details":[{"@type":"type.googleapis.com/google.firebase.fcm.v1.FcmError","errorCode":"UNREGISTERED"}]}}`, true},
		{"bare 404", 404, `{"error":{"code":404,"status":"NOT_FOUND"}}`, true},
		{"invalid argument is not a dead token", 400, `{"error":{"code":400,"status":"INVALID_ARGUMENT","details":[{"errorCode":"INVALID_ARGUMENT"}]}}`, false},
		{"sender mismatch", 403, `{"error":{"code":403,"status":"PERMISSION_DENIED","details":[{"errorCode":"SENDER_ID_MISMATCH"}]}}`, false},
		{"unavailable", 503, `{"error":{"code":503,"status":"UNAVAILABLE"}}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &stub{respond: func(r seenRequest) (int, string) {
				if r.Path == "/token" {
					return fcmOK(r)
				}
				return tc.status, tc.body
			}}
			f, _, _ := newFCM(t, s)
			err := f.Send(context.Background(), runMessage)
			if err == nil || errors.Is(err, ErrUnregistered) != tc.unregistered {
				t.Fatalf("err = %v, unregistered want %v", err, tc.unregistered)
			}
			if strings.Contains(err.Error(), runMessage.Token) {
				t.Fatalf("error names the device token: %v", err)
			}
		})
	}
}

func TestFCMTokenExchangeFailureNamesNoSecret(t *testing.T) {
	s := &stub{respond: func(seenRequest) (int, string) {
		return 400, `{"error":"invalid_grant","error_description":"Invalid JWT Signature."}`
	}}
	f, _, _ := newFCM(t, s)
	err := f.Send(context.Background(), runMessage)
	if err == nil || !strings.Contains(err.Error(), "invalid_grant") || strings.Contains(err.Error(), "eyJ") {
		t.Fatalf("err = %v", err)
	}
	if len(s.at("/v1/projects/opengtm-test/messages:send")) != 0 {
		t.Fatal("sent without an access token")
	}
}

func newAPNs(t *testing.T, s *stub) (*APNs, *ecdsa.PrivateKey) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewUnstartedServer(s)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return &APNs{KeyID: "ABC123DEFG", TeamID: "TEAM123456", Topic: "dev.opengtm.mobile", Key: key,
		BaseURL: srv.URL, HTTP: srv.Client(), Now: func() time.Time { return testNow }}, key
}

func TestAPNsSendsTheProviderTokenRequestOverHTTP2(t *testing.T) {
	s := &stub{respond: func(seenRequest) (int, string) { return 200, "" }}
	a, key := newAPNs(t, s)
	m := runMessage
	m.Token = "a1b2c3d4e5f6"
	if err := a.Send(context.Background(), m); err != nil {
		t.Fatal(err)
	}
	if len(s.seen) != 1 {
		t.Fatalf("requests: %d", len(s.seen))
	}
	r := s.seen[0]
	if r.Method != "POST" || r.Path != "/3/device/a1b2c3d4e5f6" || r.Proto != "HTTP/2.0" {
		t.Fatalf("request line: %s %s %s", r.Method, r.Path, r.Proto)
	}
	for k, want := range map[string]string{
		"apns-topic": "dev.opengtm.mobile", "apns-push-type": "alert", "apns-priority": "10",
		"apns-expiration":  strconv.FormatInt(testNow.Add(24*time.Hour).Unix(), 10),
		"apns-collapse-id": "run:abc123", "content-type": "application/json",
	} {
		if got := r.Header.Get(k); got != want {
			t.Errorf("%s = %q, want %q", k, got, want)
		}
	}
	scheme, bearer, _ := strings.Cut(r.Header.Get("authorization"), " ")
	if scheme != "bearer" {
		t.Fatalf("authorization scheme %q", scheme)
	}
	claims := jwt.MapClaims{}
	parsed, err := jwt.ParseWithClaims(bearer, claims, func(*jwt.Token) (any, error) { return &key.PublicKey, nil },
		jwt.WithValidMethods([]string{"ES256"}), jwt.WithTimeFunc(func() time.Time { return testNow }))
	if err != nil || !parsed.Valid {
		t.Fatalf("provider token does not verify with the APNs key: %v", err)
	}
	if parsed.Header["kid"] != "ABC123DEFG" || parsed.Header["alg"] != "ES256" {
		t.Fatalf("provider token header: %v", parsed.Header)
	}
	if !reflect.DeepEqual(claims, jwt.MapClaims{"iss": "TEAM123456", "iat": float64(testNow.Unix())}) {
		t.Fatalf("provider token claims: %v", claims)
	}
	jsonEqual(t, r.Body, `{
		"aps":{"alert":{"title":"OpenGTM","body":"A run finished."},"sound":"default","thread-id":"run:abc123"},
		"event":"run.completed","path":"/agents/abc123","workspace":"ws-1","server":"https://gtm.example.org"
	}`)
}

func TestAPNsKeepsOneProviderTokenForFiftyMinutes(t *testing.T) {
	s := &stub{respond: func(seenRequest) (int, string) { return 200, "" }}
	a, _ := newAPNs(t, s)
	now := testNow
	a.Now = func() time.Time { return now }
	send := func() string {
		t.Helper()
		if err := a.Send(context.Background(), runMessage); err != nil {
			t.Fatal(err)
		}
		return s.seen[len(s.seen)-1].Header.Get("authorization")
	}
	first := send()
	now = testNow.Add(49 * time.Minute)
	if send() != first {
		t.Fatal("provider token regenerated within 50 minutes (Apple throttles refreshes under 20)")
	}
	now = testNow.Add(51 * time.Minute)
	if send() == first {
		t.Fatal("provider token reused after 50 minutes (Apple rejects one older than 60)")
	}
}

func TestAPNsErrors(t *testing.T) {
	for _, tc := range []struct {
		name         string
		status       int
		body         string
		unregistered bool
	}{
		{"unregistered", 410, `{"reason":"Unregistered","timestamp":1700000000000}`, true},
		{"bad device token", 400, `{"reason":"BadDeviceToken"}`, true},
		{"token of another app", 400, `{"reason":"DeviceTokenNotForTopic"}`, true},
		{"bad topic is the operator's problem", 400, `{"reason":"TopicDisallowed"}`, false},
		{"bad provider token", 403, `{"reason":"InvalidProviderToken"}`, false},
		{"throttled", 429, `{"reason":"TooManyRequests"}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &stub{respond: func(seenRequest) (int, string) { return tc.status, tc.body }}
			a, _ := newAPNs(t, s)
			err := a.Send(context.Background(), runMessage)
			if err == nil || errors.Is(err, ErrUnregistered) != tc.unregistered {
				t.Fatalf("err = %v, unregistered want %v", err, tc.unregistered)
			}
			if strings.Contains(err.Error(), runMessage.Token) {
				t.Fatalf("error names the device token: %v", err)
			}
		})
	}
}
