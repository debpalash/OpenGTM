package api

import (
	"sort"
	"strings"
	"testing"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
)

var sendApprovalPatterns = []string{
	"GET /api/outreach/send-approvals",
	"GET /api/outreach/send-settings",
	"POST /api/outreach/send-approvals/{id}/approve",
	"POST /api/outreach/send-approvals/{id}/reject",
	"PUT /api/outreach/send-settings",
}

func TestSendApprovalRoutes(t *testing.T) {
	r := httpx.NewRouter()
	RegisterSendApprovals(r, outreachDeps(true, true))
	got := r.Patterns()
	sort.Strings(got)
	if strings.Join(got, "\n") != strings.Join(sendApprovalPatterns, "\n") {
		t.Fatalf("routes %v", got)
	}
	// they do not leak into the route set pinned to the legacy Python router
	r2 := httpx.NewRouter()
	RegisterOutreach(r2, outreachDeps(true, true))
	for _, p := range r2.Patterns() {
		if strings.Contains(p, "send-approvals") || strings.Contains(p, "send-settings") {
			t.Fatalf("RegisterOutreach registers %s", p)
		}
	}
}

func TestSendApprovalRoutesNeedOutreachFlags(t *testing.T) {
	for _, c := range []struct{ pg, on bool }{{false, false}, {true, false}, {false, true}} {
		r := httpx.NewRouter()
		RegisterSendApprovals(r, outreachDeps(c.pg, c.on))
		if n := len(r.Patterns()); n != 0 {
			t.Errorf("pg=%v on=%v: %d routes registered", c.pg, c.on, n)
		}
	}
}
