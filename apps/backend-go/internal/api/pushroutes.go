package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/db/gen"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/identity"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/push"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/tenancy"
)

const (
	maxPushBody      = 16 << 10
	maxPushToken     = 4096
	maxPushOrigin    = 255
	pushRegisterRate = "30/minute"
	// PushNotConfigured is the 409 detail of a registration for a platform this server cannot notify.
	PushNotConfigured = "Push notifications are not configured on this server."
)

// RegisterPush registers the phone notification routes (Go only; there is no FastAPI counterpart):
//
//	GET  /api/push/config              what this server can notify (any member)
//	PUT  /api/push/devices             register or update this device for the caller in the workspace
//	POST /api/push/devices/unregister  forget a device token in every workspace of the caller (sign-out)
//
// With no provider configured (d.Push nil) config reports enabled=false and registration answers 409, so a
// client never asks the user for permission on a server that could not use it.
func RegisterPush(r *httpx.Router, d Deps) {
	h := pushRoutes{d}
	auth := identity.Authenticate(d.Signer, d.Identity)
	ws := []httpx.Middleware{auth, identity.Workspace(d.Identity)}
	register := append([]httpx.Middleware(nil), ws...)
	if d.Limiter != nil {
		register = append(register, d.Limiter.Limit(pushRegisterRate))
	}
	r.Handle("GET /api/push/config", http.HandlerFunc(h.config), ws...)
	r.Handle("PUT /api/push/devices", http.HandlerFunc(h.register), register...)
	r.Handle("POST /api/push/devices/unregister", http.HandlerFunc(h.unregister), auth)
}

// draftCreated is the copilot engine's hook for a newly saved outreach draft: devices subscribed to
// draft.review in that workspace are told one is waiting. Nil when push is off.
func (d Deps) draftCreated() func(workspaceID, draftID, personName, company string) {
	n := d.Push
	if n == nil {
		return nil
	}
	return func(workspaceID, draftID, personName, company string) {
		detail := personName
		if detail != "" && company != "" {
			detail += ", "
		}
		n.Notify(workspaceID, push.Event{Kind: push.EventDraftReview, Path: "/outreach?draft=" + url.QueryEscape(draftID),
			CollapseKey: "draft:" + draftID, Detail: detail + company})
	}
}

type pushRoutes struct{ d Deps }

func (h pushRoutes) fail(w http.ResponseWriter, what string, err error) {
	h.d.logger().Error("push: "+what+" failed", "err", err)
	httpx.Detail(w, http.StatusInternalServerError, "Internal Server Error")
}

func (h pushRoutes) platforms() []string {
	out := []string{}
	for _, p := range []string{push.PlatformAndroid, push.PlatformIOS} {
		if h.d.Push.Supports(p) {
			out = append(out, p)
		}
	}
	return out
}

func (h pushRoutes) config(w http.ResponseWriter, _ *http.Request) {
	platforms := h.platforms()
	httpx.WriteJSON(w, http.StatusOK, struct {
		Enabled   bool     `json:"enabled"`
		Platforms []string `json:"platforms"`
		Events    []string `json:"events"`
	}{len(platforms) > 0, platforms, push.Events})
}

type pushDeviceBody struct {
	Platform    *string   `json:"platform"`
	Token       *string   `json:"token"`
	Origin      *string   `json:"origin"`
	Events      *[]string `json:"events"`
	ShowDetails bool      `json:"show_details"`
}

func pushFieldErr(field, msg string, input any) httpx.FieldError {
	return httpx.FieldError{Type: "value_error", Loc: []any{"body", field}, Msg: msg, Input: input}
}

// pushOrigin accepts a bare http(s) origin (scheme://host[:port]) and returns it normalized.
func pushOrigin(raw string) (string, bool) {
	u, err := url.Parse(raw)
	if err != nil || len(raw) > maxPushOrigin || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" ||
		u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		return "", false
	}
	return u.Scheme + "://" + strings.ToLower(u.Host), true
}

// parsePushDevice validates the registration body.
func parsePushDevice(raw []byte) (push.Device, []httpx.FieldError) {
	var b pushDeviceBody
	if err := json.Unmarshal(raw, &b); err != nil {
		return push.Device{}, []httpx.FieldError{{Type: "json_invalid", Loc: []any{"body"}, Msg: "JSON decode error", Input: nil}}
	}
	var errs []httpx.FieldError
	d := push.Device{ShowDetails: b.ShowDetails, Events: []string{}}
	switch {
	case b.Platform == nil:
		errs = append(errs, httpx.FieldError{Type: "missing", Loc: []any{"body", "platform"}, Msg: "Field required", Input: nil})
	case *b.Platform != push.PlatformAndroid && *b.Platform != push.PlatformIOS:
		errs = append(errs, pushFieldErr("platform", "Input should be 'android' or 'ios'", *b.Platform))
	default:
		d.Platform = *b.Platform
	}
	switch {
	case b.Token == nil:
		errs = append(errs, httpx.FieldError{Type: "missing", Loc: []any{"body", "token"}, Msg: "Field required", Input: nil})
	case *b.Token == "" || len(*b.Token) > maxPushToken || strings.ContainsAny(*b.Token, " \t\r\n"):
		// The token is a credential for this device: never echoed.
		errs = append(errs, pushFieldErr("token", "Input should be a device token of 1 to 4096 characters", nil))
	default:
		d.Token = *b.Token
	}
	switch {
	case b.Origin == nil:
		errs = append(errs, httpx.FieldError{Type: "missing", Loc: []any{"body", "origin"}, Msg: "Field required", Input: nil})
	default:
		o, ok := pushOrigin(*b.Origin)
		if !ok {
			errs = append(errs, pushFieldErr("origin", "Input should be the server origin, like https://gtm.example.org", *b.Origin))
		}
		d.Origin = o
	}
	if b.Events != nil {
		seen := map[string]bool{}
		for _, e := range *b.Events {
			if !push.KnownEvent(e) {
				errs = append(errs, pushFieldErr("events", "Input should be a list of "+strings.Join(push.Events, ", "), e))
				break
			}
			if !seen[e] {
				seen[e] = true
				d.Events = append(d.Events, e)
			}
		}
	}
	return d, errs
}

func (h pushRoutes) register(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxPushBody))
	if err != nil {
		httpx.Detail(w, http.StatusRequestEntityTooLarge, "Request body too large")
		return
	}
	dev, errs := parsePushDevice(raw)
	if len(errs) > 0 {
		httpx.ValidationError(w, errs...)
		return
	}
	if !h.d.Push.Supports(dev.Platform) {
		httpx.Detail(w, http.StatusConflict, PushNotConfigured)
		return
	}
	ctx := r.Context()
	c, ok := identity.WorkspaceFrom(ctx)
	if !ok {
		h.fail(w, "context", nil)
		return
	}
	dev.UserID = c.User.ID
	if p, ok := identity.PrincipalFrom(ctx); ok {
		dev.SessionID = p.Claims.SessionID
	}
	var saved push.Device
	if err := c.Tx(ctx, func(tx pgx.Tx) (err error) {
		saved, err = push.Upsert(ctx, tx, c.WorkspaceID, dev)
		return err
	}); err != nil {
		h.fail(w, "register", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, struct {
		ID          string   `json:"id"`
		Platform    string   `json:"platform"`
		Events      []string `json:"events"`
		ShowDetails bool     `json:"show_details"`
	}{saved.ID, saved.Platform, saved.Events, saved.ShowDetails})
}

// unregister removes the caller's registrations of a token in every workspace they can reach. It needs no
// workspace header and succeeds whether or not push is configured, so sign-out can always call it.
func (h pushRoutes) unregister(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxPushBody))
	if err != nil {
		httpx.Detail(w, http.StatusRequestEntityTooLarge, "Request body too large")
		return
	}
	var b struct {
		Token *string `json:"token"`
	}
	if json.Unmarshal(raw, &b) != nil || b.Token == nil || *b.Token == "" || len(*b.Token) > maxPushToken {
		httpx.ValidationError(w, pushFieldErr("token", "Input should be a device token of 1 to 4096 characters", nil))
		return
	}
	ctx := r.Context()
	p, ok := identity.PrincipalFrom(ctx)
	if !ok || h.d.Pool == nil {
		h.fail(w, "context", nil)
		return
	}
	rows, err := gen.New(h.d.Pool).ListWorkspacesForUser(ctx, p.User.ID)
	if err != nil {
		h.fail(w, "workspaces", err)
		return
	}
	var removed int64
	for _, ws := range rows {
		if !p.Claims.AllowsWorkspace(ws.ID) {
			continue // a workspace-scoped (SSO) session acts only in its own workspace
		}
		if err := tenancy.InWorkspace(ctx, h.d.Pool, ws.ID, func(tx pgx.Tx) error {
			n, err := push.DeleteToken(ctx, tx, ws.ID, p.User.ID, *b.Token)
			removed += n
			return err
		}); err != nil {
			h.fail(w, "unregister", err)
			return
		}
	}
	httpx.WriteJSON(w, http.StatusOK, struct {
		OK      bool  `json:"ok"`
		Removed int64 `json:"removed"`
	}{true, removed})
}
