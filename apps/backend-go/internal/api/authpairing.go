package api

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/identity"
)

// Pairing a phone with a signed-in session (docs/go-port/runbooks/device-pairing.md).
//
//	signed-in session            phone (no identity yet)
//	POST /auth/pairing           -> one-time code, shown as a QR code and as text
//	                             POST /auth/pairing/claim  {code}        -> claim token + verification code
//	GET  /auth/pairing/{id}      -> "claimed", the phone's name and the same verification code
//	POST /auth/pairing/{id}/approve   (or /deny)
//	                             POST /auth/pairing/redeem {claim_token} -> access + refresh token, once
//
// The code is single-use and short-lived, the phone gets nothing until the session that showed the code approves
// that phone, and the paired session carries the approver's user, SSO scope and authentication methods.

const (
	// pairingTTL is how long a code can be presented, and how long a claimed challenge waits for approval.
	pairingTTL = 5 * time.Minute
	// pairingPoll is how often clients are asked to poll.
	pairingPoll = 2 * time.Second

	pairingCreateRate = "10/minute"  // per signed-in user
	pairingOwnerRate  = "120/minute" // per signed-in caller: status polls, approve, deny
	pairingClaimRate  = "10/minute"  // per client IP: guesses at codes
	pairingClaimHour  = "60/hour"
	pairingRedeemRate = "120/minute" // per client IP: the waiting phone polls every pairingPoll

	pairingNotFound = "Pairing not found"
)

func registerPairing(r *httpx.Router, d Deps) {
	p := pairingRoutes{d: d}
	authn := identity.Authenticate(d.Signer, d.Identity)
	owner := []httpx.Middleware{authn}
	var claim http.Handler = http.HandlerFunc(p.claim)
	var redeem http.Handler = http.HandlerFunc(p.redeem)
	if d.Limiter != nil {
		p.createLimit = d.Limiter.Keyed(pairingCreateRate)
		owner = append(owner, d.Limiter.Limit(pairingOwnerRate))
		claim = d.Limiter.Limit(pairingClaimRate)(d.Limiter.Limit(pairingClaimHour)(claim))
		redeem = d.Limiter.Limit(pairingRedeemRate)(redeem)
	}
	r.Handle("POST /auth/pairing", http.HandlerFunc(p.create), authn)
	r.Handle("POST /auth/pairing/claim", claim)
	r.Handle("POST /auth/pairing/redeem", redeem)
	r.Handle("GET /auth/pairing/{pairing_id}", http.HandlerFunc(p.get), owner...)
	r.Handle("POST /auth/pairing/{pairing_id}/approve", http.HandlerFunc(p.approve), owner...)
	r.Handle("POST /auth/pairing/{pairing_id}/deny", http.HandlerFunc(p.deny), owner...)
}

type pairingRoutes struct {
	d           Deps
	createLimit func(w http.ResponseWriter, key string) bool
}

func (p pairingRoutes) fail(w http.ResponseWriter, what string) {
	p.d.logger().Error("auth pairing: " + what + " failed")
	httpx.Detail(w, http.StatusInternalServerError, "Internal Server Error")
}

type pairingOut struct {
	ID               string  `json:"id"`
	Status           string  `json:"status"`
	DeviceLabel      string  `json:"device_label"`
	Platform         string  `json:"platform"`
	VerificationCode *string `json:"verification_code"`
	ExpiresAt        string  `json:"expires_at"`
	PollInterval     int     `json:"poll_interval"`
}

func toPairingOut(v identity.Pairing) pairingOut {
	o := pairingOut{
		ID: v.ID, Status: v.Status, DeviceLabel: v.DeviceLabel, Platform: v.Platform,
		ExpiresAt: sessionTime(v.ExpiresAt), PollInterval: int(pairingPoll / time.Second),
	}
	// Shown only while there is a phone to compare it with.
	if v.VerificationCode != "" && (v.Status == identity.PairingClaimed || v.Status == identity.PairingApproved) {
		o.VerificationCode = &v.VerificationCode
	}
	return o
}

// create serves POST /auth/pairing. The caller must be signed in with a device session: that session is the one
// that approves, and the one whose scope the phone inherits.
func (p pairingRoutes) create(w http.ResponseWriter, r *http.Request) {
	pr, _ := identity.PrincipalFrom(r.Context())
	if pr.Claims.SessionID == "" {
		httpx.Detail(w, http.StatusForbidden, "Sign in again to pair a device")
		return
	}
	if p.createLimit != nil && !p.createLimit(w, "pair:"+strconv.Itoa(int(pr.User.ID))) {
		return
	}
	v, code, err := p.d.Identity.CreatePairing(r.Context(), pr.User.ID, pr.Claims.SessionID, pr.Claims.Workspace, pr.Claims.AMR, pairingTTL)
	if err != nil {
		p.fail(w, "create")
		return
	}
	noStore(w)
	httpx.WriteJSON(w, http.StatusCreated, struct {
		pairingOut
		Code string `json:"code"`
	}{toPairingOut(v), code})
}

// ownerError answers for a challenge the caller cannot act on. Unknown, another user's and another session's ids
// are the same 404.
func (p pairingRoutes) ownerError(w http.ResponseWriter, err error, what string) {
	switch {
	case errors.Is(err, identity.ErrPairingNotFound):
		httpx.Detail(w, http.StatusNotFound, pairingNotFound)
	case errors.Is(err, identity.ErrPairingExpired):
		httpx.Detail(w, http.StatusGone, "Pairing has expired")
	case errors.Is(err, identity.ErrPairingState):
		httpx.Detail(w, http.StatusConflict, "Pairing cannot be "+what+" now")
	default:
		p.fail(w, what)
	}
}

func (p pairingRoutes) get(w http.ResponseWriter, r *http.Request) {
	pr, _ := identity.PrincipalFrom(r.Context())
	v, err := p.d.Identity.PairingForOwner(r.Context(), pr.User.ID, pr.Claims.SessionID, r.PathValue("pairing_id"))
	if err != nil {
		p.ownerError(w, err, "read")
		return
	}
	noStore(w)
	httpx.WriteJSON(w, http.StatusOK, toPairingOut(v))
}

func (p pairingRoutes) approve(w http.ResponseWriter, r *http.Request) {
	pr, _ := identity.PrincipalFrom(r.Context())
	v, err := p.d.Identity.ApprovePairing(r.Context(), pr.User.ID, pr.Claims.SessionID, r.PathValue("pairing_id"))
	if err != nil {
		p.ownerError(w, err, "approved")
		return
	}
	p.d.logger().Info("auth pairing: approved", "user_id", pr.User.ID, "platform", v.Platform)
	noStore(w)
	httpx.WriteJSON(w, http.StatusOK, toPairingOut(v))
}

func (p pairingRoutes) deny(w http.ResponseWriter, r *http.Request) {
	pr, _ := identity.PrincipalFrom(r.Context())
	v, err := p.d.Identity.DenyPairing(r.Context(), pr.User.ID, pr.Claims.SessionID, r.PathValue("pairing_id"))
	if err != nil {
		p.ownerError(w, err, "denied")
		return
	}
	noStore(w)
	httpx.WriteJSON(w, http.StatusOK, toPairingOut(v))
}

// pairingBody reads a JSON object of optional string fields; anything else reads as empty values.
func pairingBody(w http.ResponseWriter, r *http.Request) map[string]string {
	out := map[string]string{}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxAuthBody))
	if err != nil {
		return out
	}
	var obj map[string]any
	if json.Unmarshal(raw, &obj) != nil {
		return out
	}
	for k, v := range obj {
		if s, ok := v.(string); ok {
			out[k] = s
		}
	}
	return out
}

// phoneError answers the phone. The details are deliberately coarse: the caller is unauthenticated.
func (p pairingRoutes) phoneError(w http.ResponseWriter, err error, what string) {
	switch {
	case errors.Is(err, identity.ErrPairingNotFound):
		httpx.Detail(w, http.StatusNotFound, "Pairing code is not valid")
	case errors.Is(err, identity.ErrPairingExpired):
		httpx.Detail(w, http.StatusGone, "Pairing code has expired")
	case errors.Is(err, identity.ErrPairingUsed):
		httpx.Detail(w, http.StatusConflict, "Pairing code was already used")
	case errors.Is(err, identity.ErrPairingDenied):
		httpx.Detail(w, http.StatusForbidden, "Pairing was denied")
	default:
		p.fail(w, what)
	}
}

// claim serves POST /auth/pairing/claim {code, device_label?, device_platform?}: the phone presents the code.
func (p pairingRoutes) claim(w http.ResponseWriter, r *http.Request) {
	b := pairingBody(w, r)
	c, err := p.d.Identity.ClaimPairing(r.Context(), b["code"], b["device_label"], b["device_platform"], r.UserAgent())
	if err != nil {
		p.phoneError(w, err, "claim")
		return
	}
	noStore(w)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"claim_token": c.Token, "verification_code": c.VerificationCode,
		"expires_at": sessionTime(c.ExpiresAt), "poll_interval": int(pairingPoll / time.Second),
	})
}

// redeem serves POST /auth/pairing/redeem {claim_token}: 202 while the challenge awaits approval, then the token
// pair of the new device session, once.
func (p pairingRoutes) redeem(w http.ResponseWriter, r *http.Request) {
	b := pairingBody(w, r)
	ps, err := p.d.Identity.RedeemPairing(r.Context(), b["claim_token"], p.d.Signer.RefreshTTL)
	if errors.Is(err, identity.ErrPairingWaiting) {
		noStore(w)
		httpx.WriteJSON(w, http.StatusAccepted, map[string]any{"status": "pending", "poll_interval": int(pairingPoll / time.Second)})
		return
	}
	if err != nil {
		p.phoneError(w, err, "redeem")
		return
	}
	resp, ok := authRoutes{d: p.d}.mintSession(w, ps.Username, ps.AMR, ps.Session)
	if !ok {
		return
	}
	p.d.logger().Info("auth pairing: device signed in", "user_id", ps.Session.UserID, "platform", ps.Session.Platform)
	noStore(w)
	httpx.WriteJSON(w, http.StatusOK, resp)
}
