package api

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/identity"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/leadweb"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/records"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/tenancy"
	"github.com/jackc/pgx/v5"
)

func (h recordRoutes) checkWebsite(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	wc, _ := identity.WorkspaceFrom(ctx)
	company, err := h.s.Get(ctx, wc.WorkspaceID, records.Company, r.PathValue("id"))
	if err != nil {
		h.fail(w, err)
		return
	}
	site, _ := company.Fields["website"].(string)
	if site == "" {
		if domain, _ := company.Fields["domain"].(string); domain != "" {
			site = "https://" + domain
		}
	}
	if site == "" {
		httpx.Detail(w, 422, "Add a website first")
		return
	}
	snapshot, err := leadweb.CheckProfile(ctx, site)
	if err != nil {
		httpx.Detail(w, 422, err.Error())
		return
	}
	// The website may have been edited while the remote request was in flight.
	_, err = h.s.Upsert(ctx, wc.WorkspaceID, records.Company, records.Write{CompanyID: company.ID, ExpectedVersion: &company.Version, Company: map[string]any{"website_observation": snapshot}}, "provider:website", "")
	if err != nil {
		h.fail(w, err)
		return
	}
	httpx.WriteJSON(w, 200, map[string]bool{"checked": true})
}

func (h recordRoutes) companyOutreach(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	wc, _ := identity.WorkspaceFrom(ctx)
	id := strings.TrimSpace(r.PathValue("id"))
	var result json.RawMessage
	err := tenancy.InWorkspace(ctx, h.d.Pool, wc.WorkspaceID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT json_build_object(
    'people',(SELECT count(*) FROM person_entities p WHERE p.workspace_id=c.workspace_id AND p.company_entity_id=c.id),
    'with_email',(SELECT count(*) FROM person_entities p WHERE p.workspace_id=c.workspace_id AND p.company_entity_id=c.id AND nullif(p.accepted_fields->>'email','') IS NOT NULL),
    'signals',coalesce((SELECT json_agg(t) FROM (
      SELECT s.title,s.source_url,to_timestamp(s.created_at) AS at FROM signals s
      LEFT JOIN leads l ON l.workspace_id=s.workspace_id AND l.id=s.lead_id
      WHERE s.workspace_id=c.workspace_id AND coalesce(s.company_entity_id,l.company_entity_id)=c.id
      ORDER BY s.created_at DESC,s.id DESC LIMIT 5
    ) t),'[]'::json),
    'activity', coalesce((SELECT json_agg(t ORDER BY t.at DESC) FROM (
       SELECT s.subject, s.to_email, v.event, v.at
       FROM outreach_sends s LEFT JOIN outreach_enrollments e ON e.workspace_id=s.workspace_id AND e.id=s.enrollment_id
       CROSS JOIN LATERAL (VALUES
        ('sent',s.sent_at),('replied',s.replied_at),('bounced',s.bounced_at),
        (s.status,CASE WHEN s.sent_at IS NULL AND s.bounced_at IS NULL THEN s.updated_at END)
       ) v(event,at)
       WHERE s.workspace_id=c.workspace_id AND coalesce(s.company_entity_id,e.company_entity_id)=c.id AND v.at IS NOT NULL
       ORDER BY v.at DESC,s.id DESC LIMIT 25
    ) t),'[]'::json)
   ) FROM company_entities c WHERE c.workspace_id=$1 AND c.id=$2`, wc.WorkspaceID, id).Scan(&result)
	})
	if err == pgx.ErrNoRows {
		err = records.ErrNotFound
	}
	if err != nil {
		h.fail(w, err)
		return
	}
	httpx.WriteJSON(w, 200, result)
}
