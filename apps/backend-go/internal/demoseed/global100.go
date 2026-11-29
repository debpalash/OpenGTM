package demoseed

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"

	"strconv"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/records"
	"github.com/jackc/pgx/v5"
)

// Snapshot of the first 100 rows of https://fortune.com/ranking/global500/2026/.
// Each row links the company profile used to identify its corporate website.
//
//go:embed global100.json
var global100JSON []byte

const GlobalName = "Global 100 demo"

const demoColumns = `[
 {"id":"rank","name":"Global rank","type":"lead_field","lead_field":"rank","width":95},
 {"id":"company","name":"Company","type":"lead_field","lead_field":"company","width":225},
 {"id":"website","name":"Website","type":"lead_field","lead_field":"website","width":240},
 {"id":"industry","name":"Industry","type":"lead_field","lead_field":"industry","width":220},
 {"id":"country","name":"Country / territory","type":"lead_field","lead_field":"country","width":145},
 {"id":"source_url","name":"Company profile","type":"lead_field","lead_field":"source_url","width":240},
 {"id":"company_desc","name":"Research company","type":"waterfall","target_field":"description","width":280}
]`

const pilotSteps = `[
 {"step_number":0,"subject":"Account research at {{company}}","body_html":"<p>Hi {{contact_person}},</p><p>How does your team at {{company}} check account lists before handing them to sales? I can share a short example that links each account to its company website and research source. Would that be useful?</p>","delay_hours":0},
 {"step_number":1,"subject":"A sample account list for {{company}}","body_html":"<p>Hi {{contact_person}},</p><p>Following up on the account research example. If verifying company data is on your list this quarter, I can send a three-account sample for review. Otherwise I’ll leave it here.</p>","delay_hours":72}
]`

// InstallGlobal populates a newly created personal demo workspace inside its creation transaction.
func InstallGlobal(ctx context.Context, tx pgx.Tx, ws, book, sequence string) error {
	rows, err := globalProfiles()
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO workbooks(id,workspace_id,name,description,status,source_type,source_config,columns_config,total_rows,completed_rows,sync_to_leads,budget_spent_usd,record_type)
 VALUES($1,$2,'Global 100 account research','2026 Fortune Global 500, ranked by revenue. Open a company website or profile before drafting outreach.','draft','records','{"row_storage_version":2}',$3::json,100,0,false,0,'company')`, book, ws, demoColumns)
	if err != nil {
		return err
	}
	for i, facts := range rows {
		account, err := records.Apply(ctx, tx, ws, records.Company, records.Write{Company: facts}, "import:global-100-2026", strconv.Itoa(i+1), false)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO workbook_rows(workbook_id,workspace_id,position,data,enrichments,company_entity_id,corroboration_count)
   VALUES($1,$2,$3,json_build_object('rank',$4::int,'source_url',$5::text),'{}',$6,1)`, book, ws, i, i+1, facts["source_url"], account.CompanyID)
		if err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx, `INSERT INTO outreach_sequences(id,workspace_id,name,description,steps,status,daily_limit,send_window_start,send_window_end,send_window_tz,consent_basis)
 VALUES($1,$2,'Account research introduction','Review the company in the Global 100 workbook. Enroll an opted-in contact, review both messages, then start the sequence.',$3::json,'draft',5,9,17,'America/New_York','opt_in')`, sequence, ws, pilotSteps)
	return err
}

// Read ranks from the frozen snapshot. Existing installations are matched by
// their import identity so renamed records keep their links and user edits.
func globalProfiles() ([]map[string]any, error) {
	var rows []map[string]any
	if err := json.Unmarshal(global100JSON, &rows); err != nil {
		return nil, err
	}
	if len(rows) != 100 {
		return nil, fmt.Errorf("global demo: expected 100 profiles")
	}
	for i, row := range rows {
		if row["rank"] != float64(i+1) || row["name"] == nil || row["domain"] == nil {
			return nil, fmt.Errorf("global demo: invalid profile %d", i+1)
		}
	}
	return rows, nil
}

func RefreshGlobal(ctx context.Context, tx pgx.Tx, ws string) error {
	profiles, err := globalProfiles()
	if err != nil {
		return err
	}
	for i, facts := range profiles {
		data, err := json.Marshal(facts)
		if err != nil {
			return err
		}
		// Only fill untouched fields. Correct the legacy domain when it is
		// still owned by this import and still equals the original site host.
		_, err = tx.Exec(ctx, `WITH target AS (
		 SELECT c.id,c.accepted_fields FROM record_external_identities x
		 JOIN company_entities c ON c.workspace_id=x.workspace_id AND c.id=x.record_id
		 WHERE x.workspace_id=$1 AND x.source='import:global-100-2026' AND x.record_type='company' AND x.external_id=$2
		 FOR UPDATE OF c
		), changes AS (
		 SELECT t.id,jsonb_object_agg(k.key,k.value) AS facts FROM target t CROSS JOIN jsonb_each($3::jsonb) k
		 LEFT JOIN record_field_owners o ON o.workspace_id=$1 AND o.record_type='company' AND o.record_id=t.id AND o.field_name=k.key
		 WHERE (NOT t.accepted_fields ? k.key AND o.record_id IS NULL)
		    OR (k.key='domain' AND o.source='import:global-100-2026' AND t.accepted_fields->>'domain'=regexp_replace($3::jsonb->>'website_host','^www[.]','') AND t.accepted_fields->k.key<>k.value)
		 GROUP BY t.id
		) SELECT opengtm_record_upsert($1,'company',jsonb_build_object('company_id',id,'company',facts),'import:global-100-2026','',false) FROM changes`, ws, strconv.Itoa(i+1), data)
		if err != nil {
			return err
		}
	}
	return nil
}
