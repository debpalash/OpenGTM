package push

import (
	"bytes"
	"context"
	"crypto/rsa"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const (
	// FCMBaseURL is the Firebase Cloud Messaging HTTP v1 endpoint.
	FCMBaseURL = "https://fcm.googleapis.com"
	fcmScope   = "https://www.googleapis.com/auth/firebase.messaging"
	// Notifications older than a day are no longer worth delivering.
	messageTTL     = 24 * time.Hour
	maxProviderErr = 64 << 10
)

// FCM sends through Firebase Cloud Messaging HTTP v1 with a service account.
type FCM struct {
	ProjectID   string
	ClientEmail string
	TokenURI    string
	Key         *rsa.PrivateKey
	// BaseURL overrides FCMBaseURL (tests).
	BaseURL string
	HTTP    *http.Client
	Now     func() time.Time

	mu      sync.Mutex
	access  string
	expires time.Time
}

func (f *FCM) now() time.Time {
	if f.Now != nil {
		return f.Now()
	}
	return time.Now()
}

func (f *FCM) client() *http.Client {
	if f.HTTP != nil {
		return f.HTTP
	}
	return http.DefaultClient
}

// accessToken exchanges a signed assertion for an OAuth access token (the service-account JWT bearer
// grant) and reuses it until a minute before it expires.
func (f *FCM) accessToken(ctx context.Context) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	now := f.now()
	if f.access != "" && now.Before(f.expires.Add(-time.Minute)) {
		return f.access, nil
	}
	assertion, err := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"iss": f.ClientEmail, "scope": fcmScope, "aud": f.TokenURI,
		"iat": now.Unix(), "exp": now.Add(time.Hour).Unix(),
	}).SignedString(f.Key)
	if err != nil {
		return "", fmt.Errorf("push: fcm: sign assertion: %w", err)
	}
	form := url.Values{"grant_type": {"urn:ietf:params:oauth:grant-type:jwt-bearer"}, "assertion": {assertion}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, f.TokenURI, strings.NewReader(form.Encode()))
	if err != nil {
		return "", fmt.Errorf("push: fcm: token request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := f.client().Do(req)
	if err != nil {
		return "", fmt.Errorf("push: fcm: token exchange: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, maxProviderErr))
	var tok struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int64  `json:"expires_in"`
		Error       string `json:"error"`
	}
	_ = json.Unmarshal(raw, &tok)
	if resp.StatusCode != http.StatusOK || tok.AccessToken == "" {
		// The error code only ("invalid_grant"): the body can echo the assertion.
		return "", fmt.Errorf("push: fcm: token exchange answered %d %s", resp.StatusCode, tok.Error)
	}
	if tok.ExpiresIn <= 0 {
		tok.ExpiresIn = 3600
	}
	f.access, f.expires = tok.AccessToken, now.Add(time.Duration(tok.ExpiresIn)*time.Second)
	return f.access, nil
}

type fcmNotification struct {
	Title string `json:"title"`
	Body  string `json:"body"`
}

type fcmAndroid struct {
	CollapseKey  string `json:"collapse_key,omitempty"`
	TTL          string `json:"ttl"`
	Priority     string `json:"priority"`
	Notification struct {
		ChannelID string `json:"channel_id"`
	} `json:"notification"`
}

type fcmRequest struct {
	Message struct {
		Token        string            `json:"token"`
		Notification fcmNotification   `json:"notification"`
		Data         map[string]string `json:"data,omitempty"`
		Android      fcmAndroid        `json:"android"`
	} `json:"message"`
}

// Send posts projects/{project}/messages:send.
func (f *FCM) Send(ctx context.Context, m Message) error {
	access, err := f.accessToken(ctx)
	if err != nil {
		return err
	}
	var body fcmRequest
	body.Message.Token = m.Token
	body.Message.Notification = fcmNotification{Title: m.Title, Body: m.Body}
	body.Message.Data = m.Data
	body.Message.Android.CollapseKey = m.CollapseKey
	body.Message.Android.TTL = fmt.Sprintf("%ds", int(messageTTL/time.Second))
	body.Message.Android.Priority = "HIGH"
	body.Message.Android.Notification.ChannelID = AndroidChannel
	raw, err := json.Marshal(body)
	if err != nil {
		return fmt.Errorf("push: fcm: encode: %w", err)
	}
	base := f.BaseURL
	if base == "" {
		base = FCMBaseURL
	}
	endpoint := strings.TrimRight(base, "/") + "/v1/projects/" + url.PathEscape(f.ProjectID) + "/messages:send"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(raw))
	if err != nil {
		return fmt.Errorf("push: fcm: request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+access)
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	resp, err := f.client().Do(req)
	if err != nil {
		return fmt.Errorf("push: fcm: send: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxProviderErr))
		return nil
	}
	rawErr, _ := io.ReadAll(io.LimitReader(resp.Body, maxProviderErr))
	var e struct {
		Error struct {
			Status  string `json:"status"`
			Details []struct {
				ErrorCode string `json:"errorCode"`
			} `json:"details"`
		} `json:"error"`
	}
	_ = json.Unmarshal(rawErr, &e)
	code := e.Error.Status
	for _, d := range e.Error.Details {
		if d.ErrorCode != "" {
			code = d.ErrorCode
		}
	}
	if code == "UNREGISTERED" || (resp.StatusCode == http.StatusNotFound && (code == "" || code == "NOT_FOUND")) {
		return ErrUnregistered
	}
	if resp.StatusCode == http.StatusUnauthorized {
		// The cached access token was revoked: fetch a new one for the next message.
		f.mu.Lock()
		f.access = ""
		f.mu.Unlock()
	}
	return fmt.Errorf("push: fcm: send answered %d %s", resp.StatusCode, code)
}
