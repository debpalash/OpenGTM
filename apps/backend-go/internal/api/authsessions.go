package api

import (
	"net/http"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/identity"
)

// Device sessions of the signed-in user ("Devices" in settings). They are the user's own, in every workspace, so
// the routes live under /auth and take no workspace. A caller signed in through a workspace's SSO (a scoped token)
// sees and revokes only the sessions of that same scope: the workspace's identity provider vouches for nothing else.
// An id that is unknown, already ended, or another user's answers 404.

const sessionNotFound = "Session not found"

func registerSessions(r *httpx.Router, d Deps) {
	s := sessionRoutes{d}
	authn := identity.Authenticate(d.Signer, d.Identity)
	r.Handle("GET /auth/sessions", http.HandlerFunc(s.list), authn)
	r.Handle("POST /auth/sessions/revoke-others", http.HandlerFunc(s.revokeOthers), authn)
	r.Handle("DELETE /auth/sessions/{session_id}", http.HandlerFunc(s.revoke), authn)
}

type sessionRoutes struct{ d Deps }

func (s sessionRoutes) fail(w http.ResponseWriter, what string) {
	s.d.logger().Error("auth sessions: " + what + " failed")
	httpx.Detail(w, http.StatusInternalServerError, "Internal Server Error")
}

type sessionOut struct {
	ID          string  `json:"id"`
	DeviceLabel string  `json:"device_label"`
	Platform    string  `json:"platform"`
	AuthMethod  string  `json:"auth_method"`
	WorkspaceID *string `json:"workspace_id"`
	CreatedAt   string  `json:"created_at"`
	LastUsedAt  string  `json:"last_used_at"`
	ExpiresAt   string  `json:"expires_at"`
	Current     bool    `json:"current"`
}

func sessionTime(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05Z") }

func toSessionOut(v identity.Session, current string) sessionOut {
	o := sessionOut{
		ID: v.ID, DeviceLabel: v.DeviceLabel, Platform: v.Platform, AuthMethod: v.AuthMethod,
		CreatedAt: sessionTime(v.CreatedAt), LastUsedAt: sessionTime(v.LastUsedAt), ExpiresAt: sessionTime(v.ExpiresAt),
		Current: v.ID == current,
	}
	if v.Workspace != "" {
		o.WorkspaceID = &v.Workspace
	}
	return o
}

// list serves GET /auth/sessions: the caller's usable sessions, the one making the request first.
func (s sessionRoutes) list(w http.ResponseWriter, r *http.Request) {
	p, _ := identity.PrincipalFrom(r.Context())
	rows, err := s.d.Identity.ListSessions(r.Context(), p.User.ID, p.Claims.Workspace)
	if err != nil {
		s.fail(w, "list")
		return
	}
	out := make([]sessionOut, 0, len(rows))
	for _, v := range rows {
		if v.ID == p.Claims.SessionID {
			out = append(out, toSessionOut(v, p.Claims.SessionID))
		}
	}
	for _, v := range rows {
		if v.ID != p.Claims.SessionID {
			out = append(out, toSessionOut(v, p.Claims.SessionID))
		}
	}
	noStore(w)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"sessions": out})
}

// revoke serves DELETE /auth/sessions/{session_id}. Revoking the session making the request signs it out.
func (s sessionRoutes) revoke(w http.ResponseWriter, r *http.Request) {
	p, _ := identity.PrincipalFrom(r.Context())
	reason := identity.RevokedByUser
	if r.PathValue("session_id") == p.Claims.SessionID {
		reason = identity.RevokedSignOut
	}
	ok, err := s.d.Identity.RevokeSession(r.Context(), p.User.ID, r.PathValue("session_id"), p.Claims.Workspace, reason)
	if err != nil {
		s.fail(w, "revoke")
		return
	}
	if !ok {
		httpx.Detail(w, http.StatusNotFound, sessionNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// revokeOthers serves POST /auth/sessions/revoke-others: every session of the caller but the one making the request.
func (s sessionRoutes) revokeOthers(w http.ResponseWriter, r *http.Request) {
	p, _ := identity.PrincipalFrom(r.Context())
	n, err := s.d.Identity.RevokeOtherSessions(r.Context(), p.User.ID, p.Claims.SessionID, p.Claims.Workspace, identity.RevokedByUser)
	if err != nil {
		s.fail(w, "revoke others")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]int64{"revoked": n})
}
