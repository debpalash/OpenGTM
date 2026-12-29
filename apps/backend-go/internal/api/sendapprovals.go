package api

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/jackc/pgx/v5"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/identity"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/outreachsend"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/tenancy"
)

// The human approval queue for sends. Every cold send waits here until a person
// approves it (internal/outreachsend/approval.go); Germany and Austria never reach
// it as approvable: they are listed as blocked with the reason.
//
//	GET  /api/outreach/send-approvals?status=pending|approved|rejected|blocked
//	POST /api/outreach/send-approvals/{id}/approve   {"note": "..."}
//	POST /api/outreach/send-approvals/{id}/reject    {"note": "..."}
//	GET  /api/outreach/send-settings                 {"auto_approve_warm": false}
//	PUT  /api/outreach/send-settings                 {"auto_approve_warm": true}
//
// Listing needs any member; deciding and changing the setting need outreach.write
// (admin), like every other outreach write.

type approvalRoutes struct{ seqRoutes }

// RegisterSendApprovals registers the approval queue routes. It is kept apart from
// RegisterOutreach, whose route set is pinned to the legacy Python router.
func RegisterSendApprovals(r *httpx.Router, d Deps) {
	if !d.outreachRoutesEnabled("send-approvals") {
		return
	}
	h := approvalRoutes{seqRoutes{d: d}}
	authn := identity.Authenticate(d.Signer, d.Identity)
	read := []httpx.Middleware{authn, identity.Workspace(d.Identity)}
	write := []httpx.Middleware{authn, identity.Workspace(d.Identity), identity.RequireRole("outreach.write", "admin")}
	r.Handle("GET /api/outreach/send-approvals", http.HandlerFunc(h.list), read...)
	r.Handle("POST /api/outreach/send-approvals/{id}/approve", http.HandlerFunc(h.decide(true)), write...)
	r.Handle("POST /api/outreach/send-approvals/{id}/reject", http.HandlerFunc(h.decide(false)), write...)
	r.Handle("GET /api/outreach/send-settings", http.HandlerFunc(h.getSettings), read...)
	r.Handle("PUT /api/outreach/send-settings", http.HandlerFunc(h.putSettings), write...)
}

var approvalStatuses = map[string]bool{"": true, "pending": true, "approved": true, "rejected": true, "blocked": true}

func (h approvalRoutes) list(w http.ResponseWriter, r *http.Request) {
	ws, ok := h.ws(w, r)
	if !ok {
		return
	}
	status := r.URL.Query().Get("status")
	if !approvalStatuses[status] {
		httpx.Detail(w, http.StatusBadRequest, "status must be pending, approved, rejected or blocked")
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	var list []outreachsend.Approval
	err := tenancy.InWorkspace(r.Context(), h.d.Pool, ws, func(tx pgx.Tx) (e error) {
		list, e = outreachsend.ListApprovals(r.Context(), tx, ws, status, limit)
		return e
	})
	if err != nil {
		h.fail(w, "send approvals list", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, list)
}

type decisionBody struct {
	Note string `json:"note"`
}

func (h approvalRoutes) decide(approve bool) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		c, ok := identity.WorkspaceFrom(r.Context())
		if !ok {
			httpx.Detail(w, http.StatusInternalServerError, "Internal Server Error")
			return
		}
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil || id < 1 {
			httpx.Detail(w, http.StatusNotFound, "Send approval not found")
			return
		}
		var body decisionBody
		if r.ContentLength != 0 {
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
				httpx.Detail(w, http.StatusBadRequest, "Invalid JSON body")
				return
			}
		}
		var res *outreachsend.Approval
		var derr error
		err = tenancy.InWorkspace(r.Context(), h.d.Pool, c.WorkspaceID, func(tx pgx.Tx) error {
			res, derr = outreachsend.Decide(r.Context(), tx, c.WorkspaceID, id, c.User.ID, c.Role, approve, body.Note)
			// Business refusals still commit: the jurisdiction block and its audit event must persist.
			if errors.Is(derr, outreachsend.ErrBlocked) || errors.Is(derr, outreachsend.ErrContentChanged) {
				return nil
			}
			return derr
		})
		switch {
		case errors.Is(derr, outreachsend.ErrApprovalNotFound):
			httpx.Detail(w, http.StatusNotFound, "Send approval not found")
		case errors.Is(derr, outreachsend.ErrNotPending):
			httpx.Detail(w, http.StatusConflict, "Send approval is already "+res.Status)
		case errors.Is(derr, outreachsend.ErrBlocked):
			httpx.Detail(w, http.StatusForbidden, res.BlockReason)
		case errors.Is(derr, outreachsend.ErrContentChanged):
			httpx.Detail(w, http.StatusConflict, derr.Error())
		case err != nil:
			h.fail(w, "send approval decide", err)
		default:
			httpx.WriteJSON(w, http.StatusOK, res)
		}
	}
}

type sendSettings struct {
	AutoApproveWarm bool `json:"auto_approve_warm"`
}

func (h approvalRoutes) getSettings(w http.ResponseWriter, r *http.Request) {
	ws, ok := h.ws(w, r)
	if !ok {
		return
	}
	var on bool
	err := tenancy.InWorkspace(r.Context(), h.d.Pool, ws, func(tx pgx.Tx) (e error) {
		on, e = outreachsend.AutoApproveWarm(r.Context(), tx, ws)
		return e
	})
	if err != nil {
		h.fail(w, "send settings get", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, sendSettings{AutoApproveWarm: on})
}

// putSettings turns warm follow-up auto-approval on or off. It only ever affects
// follow-ups inside an enrolment that already got a sent message; first-touch cold
// email always needs a human whatever this says.
func (h approvalRoutes) putSettings(w http.ResponseWriter, r *http.Request) {
	c, ok := identity.WorkspaceFrom(r.Context())
	if !ok {
		httpx.Detail(w, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	var body struct {
		AutoApproveWarm *bool `json:"auto_approve_warm"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&body); err != nil || body.AutoApproveWarm == nil {
		httpx.Detail(w, http.StatusBadRequest, "auto_approve_warm (true or false) is required")
		return
	}
	err := tenancy.InWorkspace(r.Context(), h.d.Pool, c.WorkspaceID, func(tx pgx.Tx) error {
		return outreachsend.SetAutoApproveWarm(r.Context(), tx, c.WorkspaceID, *body.AutoApproveWarm, c.User.ID)
	})
	if err != nil {
		h.fail(w, "send settings put", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, sendSettings{AutoApproveWarm: *body.AutoApproveWarm})
}
