const path = "/api/workbooks/global-100"

// Rank and company identity are pinned by the editor, not repeated as dynamic columns.
const columns = [
  { id: "description", name: "Company research", type: "research", width: 360 },
  { id: "industry", name: "Industry", type: "lead_field", width: 230 },
  { id: "country", name: "Country / territory", type: "lead_field", width: 160 },
  { id: "website", name: "Website", type: "lead_field", width: 210 },
  { id: "revenue_usd_millions", name: "Revenue (USD millions)", type: "lead_field", width: 190 },
  { id: "employee_count_exact", name: "Employees", type: "lead_field", width: 130 },
  { id: "sector", name: "Sector", type: "lead_field", width: 180 },
  { id: "city", name: "City", type: "lead_field", width: 160 },
  { id: "source_url", name: "Fortune profile", type: "lead_field", width: 280 },
]
const exportFields = [
  { id: "rank", name: "Global rank" },
  { id: "name", name: "Company" },
  { id: "domain", name: "Domain" },
  ...columns,
  { id: "research_source_url", name: "Research source" },
  { id: "research_checked_at", name: "Research checked" },
  { id: "website_final_url", name: "Retrieved website" },
  { id: "website_checked_at", name: "Website checked" },
  { id: "website_check", name: "Website check" },
]

function workbookRow(company) {
  const citations = [{ url: company.source_url, title: `Fortune · ${company.name}`, quoted_text: "" }]
  if (company.research_source_url) {
    citations.push({
      url: company.research_source_url, title: `${company.name} · Company research`,
      fetched_at: company.research_checked_at, quoted_text: "",
    })
  }
  if (company.website_final_url && company.website_final_url !== company.research_source_url) {
    citations.push({
      url: company.website_final_url, title: company.website_title || company.name,
      fetched_at: company.website_checked_at, quoted_text: company.website_description || "",
    })
  }
  const data = { rank: company.rank, name: company.name, domain: company.domain }
  for (const column of columns) {
    if (column.type === "lead_field") data[column.id] = company[column.id]
  }
  return {
    row_id: company.rank, lead_id: null, lead: {}, data,
    canonical_entity_id: company.id,
    enrichments: {
      description: {
        value: company.description, status: "complete",
        research: { answer: company.description, citations, synthesis_fallback: false },
      },
    },
  }
}

function csvCell(value) {
  let text = String(value ?? "")
  if (/^\s*[=+@-]/.test(text)) text = "'" + text
  return `"${text.replaceAll('"', '""')}"`
}

function exportCsv(rows) {
  const lines = [exportFields.map(field => csvCell(field.name)).join(",")]
  for (const row of rows) lines.push(exportFields.map(field => csvCell(row[field.id])).join(","))
  return new Response(lines.join("\r\n") + "\r\n", {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="global-100.csv"' },
  })
}

function invalid(detail) {
  return Response.json({ detail }, { status: 400 })
}

export function workbooks({ method, url, companies, createdAt }) {
  const exporting = url.pathname === `${path}/export.csv`
  if (method !== "GET" || (!exporting && url.pathname !== path)) return

  const params = url.searchParams
  for (const key of params.keys()) {
    if (key !== "search" && !(exporting ? key === "row_ids" : key === "page" || key === "page_size")) {
      return invalid("Unsupported workbook filter.")
    }
  }
  const search = (params.get("search") || "").trim().toLowerCase()
  if (search.length > 200 || params.getAll("search").length > 1) return invalid("Use one search of up to 200 characters.")
  const matches = search ? companies.filter(company => exportFields.some(({ id }) =>
    String(company[id] ?? "").toLowerCase().includes(search))) : companies

  if (exporting) {
    const ids = params.getAll("row_ids")
    if (!ids.length) return exportCsv(matches)
    if (ids.length > companies.length) return invalid("Too many selected rows.")
    const selected = new Set(ids)
    const rows = matches.filter(company => selected.has(String(company.rank)))
    if (rows.length !== ids.length) return invalid("Select distinct rows matching the current search.")
    return exportCsv(rows)
  }

  const page = params.get("page") ?? "1"
  const size = params.get("page_size") ?? "25"
  if (![page, size].every(value => /^(?:[1-9]\d?|100)$/.test(value))) return invalid("Page and page size must be integers from 1 to 100.")
  const start = (Number(page) - 1) * Number(size)
  const end = start + Number(size)
  const timestamp = new Date(createdAt).toISOString()
  return Response.json({
    workbook: {
      id: "global-100", name: "Global 100 account research", description: "2026 Fortune Global 500, ranked by revenue.",
      status: "draft", filter_criteria: null, columns_config: columns, total_rows: companies.length, completed_rows: 0,
      created_at: timestamp, updated_at: timestamp, last_run_at: null,
    },
    rows: matches.slice(start, end).map(workbookRow), total_rows: companies.length, query_total_rows: matches.length,
    page: Number(page), page_size: Number(size), has_more: end < matches.length,
  })
}
