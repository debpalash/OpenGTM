package push

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const (
	// APNsProduction and APNsSandbox are the Apple Push Notification service hosts (HTTP/2 only).
	APNsProduction = "https://api.push.apple.com"
	APNsSandbox    = "https://api.sandbox.push.apple.com"
	// Apple rejects a provider token older than an hour and throttles one refreshed more often than every
	// 20 minutes: keep each for 50.
	apnsTokenLife = 50 * time.Minute
)

// APNs sends through the Apple Push Notification service with a provider token (.p8 key).
type APNs struct {
	KeyID  string
	TeamID string
	Topic  string // the app's bundle id
	Key    *ecdsa.PrivateKey
	// BaseURL is APNsProduction, APNsSandbox, or a stub (tests).
	BaseURL string
	// HTTP must speak HTTP/2 to the host.
	HTTP *http.Client
	Now  func() time.Time

	mu     sync.Mutex
	bearer string
	issued time.Time
}

func (a *APNs) now() time.Time {
	if a.Now != nil {
		return a.Now()
	}
	return time.Now()
}

func (a *APNs) providerToken() (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.now()
	if a.bearer != "" && now.Sub(a.issued) < apnsTokenLife {
		return a.bearer, nil
	}
	t := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.MapClaims{"iss": a.TeamID, "iat": now.Unix()})
	t.Header["kid"] = a.KeyID
	signed, err := t.SignedString(a.Key)
	if err != nil {
		return "", fmt.Errorf("push: apns: sign provider token: %w", err)
	}
	a.bearer, a.issued = signed, now
	return signed, nil
}

// Send posts /3/device/{token}.
func (a *APNs) Send(ctx context.Context, m Message) error {
	bearer, err := a.providerToken()
	if err != nil {
		return err
	}
	aps := map[string]any{"alert": map[string]string{"title": m.Title, "body": m.Body}, "sound": "default"}
	if m.CollapseKey != "" {
		aps["thread-id"] = m.CollapseKey
	}
	payload := map[string]any{}
	for k, v := range m.Data {
		payload[k] = v
	}
	payload["aps"] = aps
	raw, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("push: apns: encode: %w", err)
	}
	base := a.BaseURL
	if base == "" {
		base = APNsProduction
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		strings.TrimRight(base, "/")+"/3/device/"+url.PathEscape(m.Token), bytes.NewReader(raw))
	if err != nil {
		return fmt.Errorf("push: apns: request: %w", err)
	}
	req.Header.Set("authorization", "bearer "+bearer)
	req.Header.Set("apns-topic", a.Topic)
	req.Header.Set("apns-push-type", "alert")
	req.Header.Set("apns-priority", "10")
	req.Header.Set("apns-expiration", strconv.FormatInt(a.now().Add(messageTTL).Unix(), 10))
	if m.CollapseKey != "" {
		req.Header.Set("apns-collapse-id", collapseID(m.CollapseKey))
	}
	req.Header.Set("Content-Type", "application/json")
	client := a.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("push: apns: send: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxProviderErr))
		return nil
	}
	rawErr, _ := io.ReadAll(io.LimitReader(resp.Body, maxProviderErr))
	var e struct {
		Reason string `json:"reason"`
	}
	_ = json.Unmarshal(rawErr, &e)
	switch {
	case resp.StatusCode == http.StatusGone,
		resp.StatusCode == http.StatusBadRequest && (e.Reason == "BadDeviceToken" || e.Reason == "DeviceTokenNotForTopic"):
		return ErrUnregistered
	case resp.StatusCode == http.StatusForbidden && e.Reason == "ExpiredProviderToken":
		a.mu.Lock()
		a.bearer = ""
		a.mu.Unlock()
	}
	return fmt.Errorf("push: apns: send answered %d %s", resp.StatusCode, e.Reason)
}

// collapseID fits apns-collapse-id's 64-byte limit.
func collapseID(s string) string {
	if len(s) > 64 {
		return s[:64]
	}
	return s
}
