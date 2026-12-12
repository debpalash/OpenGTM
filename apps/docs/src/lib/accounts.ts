import snapshot from '../../../backend-go/internal/demoseed/global100.json';

// Ship only the display fields, not the raw DNS and website observations.
export const accounts = snapshot.map(row => ({
  name: row.name, domain: row.domain, sector: row.sector, industry: row.industry,
  country: row.country, employees: row.employee_count_exact, description: row.description,
  source: row.source_url, year: row.ranking_year,
  brief: row.research_source_url ? {
    source: row.research_source_url, date: row.research_checked_at,
    teams: row.target_roles, hypothesis: row.fit_hypothesis, draft: row.outreach_draft,
  } : null,
}));

export type Account = typeof accounts[number];
