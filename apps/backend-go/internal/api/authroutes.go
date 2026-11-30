package api

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/auth"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/identity"
)

const maxAuthBody = 1 << 20

var wwwBearer = httpx.Header{Key: "WWW-Authenticate", Value: "Bearer"}

// RegisterAuth registers /auth/token, /auth/refresh, /auth/logout, /auth/me, the device session routes
// (/auth/sessions, authsessions.go), the workspace SSO login routes (/auth/sso/*, authsso.go) and the first-admin
// /auth/setup routes.
func RegisterAuth(r *httpx.Router, d Deps) {
	a := authRoutes{d: d}
	if d.Limiter != nil {
		perMin, perHour := d.Limiter.Keyed(tokenUserRate), d.Limiter.Keyed(tokenUserHourRate)
		a.userLimit = func(w http.ResponseWriter, key string) bool { return perMin(w, key) && perHour(w, key) }
	}
	var token http.Handler = http.HandlerFunc(a.token)
	var refresh http.Handler = http.HandlerFunc(a.refresh)
	var logout http.Handler = http.HandlerFunc(a.logout)
	if d.Limiter != nil {
		// Online password guessing (final security M2): per client IP (X-Real-IP only from a trusted proxy) on both
		// routes, and per username on /auth/token (userLimit, checked before the bcrypt verify). 429 carries Retry-After.
		token = d.Limiter.Limit(tokenIPRate)(token)
		refresh = d.Limiter.Limit(refreshIPRate)(refresh)
		logout = d.Limiter.Limit(refreshIPRate)(logout)
	}
	r.Handle("POST /auth/token", token)
	r.Handle("POST /auth/refresh", refresh)
	r.Handle("POST /auth/logout", logout)
	registerSessions(r, d)
	registerPairing(r, d)
	r.Handle("GET /auth/me", http.HandlerFunc(a.me), identity.Authenticate(d.Signer, d.Identity))
	registerSSOLogin(r, d)
	registerSetup(r, d)
}

// Login throttles: a small burst per window, then 429 until it reopens.
const (
	tokenIPBurst      = 20
	tokenUserBurst    = 5
	refreshIPBurst    = 60
	tokenIPRate       = "20/minute" // tokenIPBurst
	tokenUserRate     = "5/minute"  // tokenUserBurst
	tokenUserHourRate = "30/hour"
	refreshIPRate     = "60/minute" // refreshIPBurst
)

type authRoutes struct {
	d Deps
	// userLimit throttles /auth/token per normalised username (nil: no limiter wired).
	userLimit func(w http.ResponseWriter, key string) bool
}

type tokenResponse struct {
	AccessToken  string `json:"access_token"`
	TokenType    string `json:"token_type"`
	RefreshToken string `json:"refresh_token"`
}

func (a authRoutes) log() *slog.Logger {
	if a.d.Log != nil {
		return a.d.Log
	}
	return slog.Default()
}

// device is how the client of a sign-in describes itself; both values are optional and only label the session.
type device struct{ label, platform, userAgent string }

// signIn records a device session for u and issues its access + refresh pair, scoped to the SSO workspace ws
// (sso_ws) when ws is not "".
func (a authRoutes) signIn(w http.ResponseWriter, r *http.Request, u identity.User, amr []string, ws, method string, dev device) (tokenResponse, bool) {
	sess, err := a.d.Identity.CreateSession(r.Context(), identity.NewSession{
		UserID: u.ID, Workspace: ws, DeviceLabel: dev.label, Platform: dev.platform, UserAgent: dev.userAgent,
		AuthMethod: method, TTL: a.d.Signer.RefreshTTL, Refresh: true,
	})
	if err != nil {
		a.log().Error("auth: create session failed")
		httpx.Detail(w, http.StatusInternalServerError, "Internal Server Error")
		return tokenResponse{}, false
	}
	return a.mintSession(w, u.Username, amr, sess)
}

// mintSession issues the access token of sess and the refresh token of its current generation.
func (a authRoutes) mintSession(w http.ResponseWriter, sub string, amr []string, sess identity.Session) (tokenResponse, bool) {
	acc, err := a.d.Signer.SessionAccess(sub, amr, sess.Workspace, sess.ID)
	if err == nil {
		var ref string
		if ref, err = a.d.Signer.SessionRefresh(sub, amr, sess.Workspace, sess.ID, sess.RefreshGen); err == nil {
			return tokenResponse{acc, "bearer", ref}, true
		}
	}
	a.log().Error("auth: mint token failed")
	httpx.Detail(w, http.StatusInternalServerError, "Internal Server Error")
	return tokenResponse{}, false
}

func formField(r *http.Request, name string) (string, bool) {
	v := r.PostForm.Get(name)
	return v, v != "" // FastAPI treats an empty required form value as missing
}

// dummyVerify is a seam so tests can observe the constant-time equalizer.
var dummyVerify = auth.DummyVerify

// noStore marks credential-bearing responses as uncacheable (RFC 6749 5.1).
func noStore(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
}

func (a authRoutes) token(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxAuthBody)
	_ = r.ParseMultipartForm(maxAuthBody) // also parses urlencoded; other content types leave PostForm empty
	var errs []httpx.FieldError
	username, okU := formField(r, "username")
	password, okP := formField(r, "password")
	if !okU {
		errs = append(errs, httpx.FieldError{Type: "missing", Loc: []any{"body", "username"}, Msg: "Field required"})
	}
	if !okP {
		errs = append(errs, httpx.FieldError{Type: "missing", Loc: []any{"body", "password"}, Msg: "Field required"})
	}
	if gt := r.PostForm.Get("grant_type"); gt != "" && gt != "password" {
		errs = append(errs, httpx.FieldError{Type: "string_pattern_mismatch", Loc: []any{"body", "grant_type"},
			Msg: "String should match pattern '^password$'", Input: gt})
	}
	if len(errs) > 0 {
		httpx.ValidationError(w, errs...)
		return
	}
	if a.userLimit != nil && !a.userLimit(w, "login:"+strings.ToLower(strings.TrimSpace(username))) {
		return
	}
	bad := func() {
		httpx.Detail(w, http.StatusUnauthorized, "Incorrect username or password", wwwBearer)
	}
	u, hash, err := a.d.Identity.PasswordHashByUsername(r.Context(), username)
	if errors.Is(err, identity.ErrNotFound) {
		dummyVerify()
		bad()
		return
	}
	if err != nil {
		a.log().Error("auth: user lookup failed")
		httpx.Detail(w, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	if hash == "" {
		// SSO-only / no local password: spend the same time as a real verify.
		dummyVerify()
		bad()
		return
	}
	// The inactive check follows the real verify so a disabled account costs
	// the same time and answers the same 401 as a wrong password (S-L22).
	if !auth.VerifyPassword(password, hash) || !u.IsActive {
		bad()
		return
	}
	// Optional: what the device calls itself in the user's devices list.
	dev := device{r.PostForm.Get("device_label"), r.PostForm.Get("device_platform"), r.UserAgent()}
	resp, ok := a.signIn(w, r, u, []string{"pwd"}, "", "pwd", dev)
	if !ok {
		return
	}
	if err := a.d.Identity.TouchLastLogin(r.Context(), u.ID); err != nil {
		a.log().Error("auth: update last_login failed")
		httpx.Detail(w, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	noStore(w)
	httpx.WriteJSON(w, http.StatusOK, resp)
}

func (a authRoutes) refresh(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxAuthBody))
	if err != nil {
		httpx.ValidationError(w, httpx.FieldError{Type: "json_invalid", Loc: []any{"body", 0}, Msg: "JSON decode error", Input: map[string]any{}})
		return
	}
	var body any
	if err := json.Unmarshal(raw, &body); err != nil {
		httpx.ValidationError(w, httpx.FieldError{Type: "json_invalid", Loc: []any{"body", 0}, Msg: "JSON decode error", Input: map[string]any{}})
		return
	}
	obj, isObj := body.(map[string]any)
	if !isObj {
		httpx.ValidationError(w, httpx.FieldError{Type: "model_attributes_type", Loc: []any{"body"},
			Msg: "Input should be a valid dictionary or object to extract fields from", Input: body})
		return
	}
	rt, present := obj["refresh_token"]
	if !present {
		httpx.ValidationError(w, httpx.FieldError{Type: "missing", Loc: []any{"body", "refresh_token"}, Msg: "Field required", Input: obj})
		return
	}
	tok, isStr := rt.(string)
	if !isStr {
		httpx.ValidationError(w, httpx.FieldError{Type: "string_type", Loc: []any{"body", "refresh_token"}, Msg: "Input should be a valid string", Input: rt})
		return
	}
	invalid := func() { httpx.Detail(w, http.StatusUnauthorized, "Invalid refresh token", wwwBearer) }
	claims, err := a.d.Signer.ParseAny(tok)
	if err != nil || claims.Type != "refresh" || claims.Sub == "" {
		invalid()
		return
	}
	u, err := a.d.Identity.ByUsername(r.Context(), claims.Sub)
	if errors.Is(err, identity.ErrNotFound) || (err == nil && !u.IsActive) {
		invalid()
		return
	}
	if err != nil {
		a.log().Error("auth: user lookup failed")
		httpx.Detail(w, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	amr := claims.AMR
	if len(amr) == 0 {
		amr = []string{"pwd"}
	}
	// A workspace-scoped (SSO) session stays scoped across refreshes: the scope is the session's.
	grace := a.d.Config.RefreshReuseGrace
	var sess identity.Session
	if claims.SessionID != "" {
		sess, err = a.d.Identity.RotateRefresh(r.Context(), claims.SessionID, u.ID, claims.Workspace, claims.Gen, a.d.Signer.RefreshTTL, grace)
	} else {
		// A refresh token from before device sessions: exchanged once for a session, then it is spent.
		method := "pwd"
		if claims.Workspace != "" {
			method = "sso"
		}
		sess, err = a.d.Identity.AdoptLegacyRefresh(r.Context(), identity.LegacyTokenHash(tok), identity.NewSession{
			UserID: u.ID, Workspace: claims.Workspace, UserAgent: r.UserAgent(), AuthMethod: method, TTL: a.d.Signer.RefreshTTL,
		}, grace)
	}
	if errors.Is(err, identity.ErrSessionInvalid) {
		invalid()
		return
	}
	if err != nil {
		a.log().Error("auth: refresh session failed")
		httpx.Detail(w, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	if resp, ok := a.mintSession(w, claims.Sub, amr, sess); ok {
		noStore(w)
		httpx.WriteJSON(w, http.StatusOK, resp)
	}
}

// logout ends the caller's device session: POST /auth/logout with the refresh token in the body
// ({"refresh_token": "..."}), the access token as a bearer, or both. It always answers 204 and says nothing about
// the tokens: a client signs out locally whatever happens here, and a token that was already useless stays so.
func (a authRoutes) logout(w http.ResponseWriter, r *http.Request) {
	seen := map[string]bool{}
	end := func(c auth.Claims, err error) {
		if err != nil || c.Sub == "" || c.SessionID == "" || seen[c.SessionID] {
			return
		}
		seen[c.SessionID] = true
		u, err := a.d.Identity.ByUsername(r.Context(), c.Sub)
		if err == nil {
			_, err = a.d.Identity.RevokeSession(r.Context(), u.ID, c.SessionID, "", identity.RevokedSignOut)
		}
		if err != nil && !errors.Is(err, identity.ErrNotFound) {
			a.log().Error("auth: sign-out failed")
		}
	}
	if tok, ok := identity.BearerToken(r); ok {
		end(a.d.Signer.ParseAccess(tok))
	}
	var body struct {
		RefreshToken string `json:"refresh_token"`
	}
	raw, _ := io.ReadAll(http.MaxBytesReader(w, r.Body, maxAuthBody))
	if json.Unmarshal(raw, &body) == nil && body.RefreshToken != "" {
		if c, err := a.d.Signer.ParseAny(body.RefreshToken); err != nil || c.Type == "refresh" {
			end(c, err)
		}
	}
	noStore(w)
	w.WriteHeader(http.StatusNoContent)
}

func (a authRoutes) me(w http.ResponseWriter, r *http.Request) {
	p, _ := identity.PrincipalFrom(r.Context())
	httpx.WriteJSON(w, http.StatusOK, p.User)
}
