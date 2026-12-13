const source = "import:global-100-2026"

export function companyRecord({ id, ...fields }, createdAt) {
  return {
    id,
    record_type: "company",
    company_id: id,
    person_id: null,
    employment_id: null,
    version: 1,
    updated_at: new Date(createdAt).toISOString(),
    external_ids: [{ source, external_id: String(fields.rank) }],
    fields,
  }
}

// Search literal values, never field names or serialized object keys.
function matches(value, search) {
  if (value && typeof value === "object") {
    for (const key in value) if (matches(value[key], search)) return true
    return false
  }
  return value != null && String(value).toLowerCase().includes(search)
}

function page({ url, companies, createdAt }) {
  const params = url.searchParams
  const limit = Number(params.get("limit") ?? 100)
  const offset = Number(params.get("offset") ?? 0)
  const search = (params.get("search") ?? "").trim().toLowerCase()
  const filter = params.get("filter") ?? "all"
  const sort = params.get("sort") ?? "rank"
  const direction = params.get("direction") ?? "asc"
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500 ||
      !Number.isSafeInteger(offset) || offset < 0 || search.length > 256 ||
      !["all", "brief", "website_unavailable"].includes(filter) ||
      !["rank", "name", "employees"].includes(sort) ||
      !["asc", "desc"].includes(direction)) {
    return Response.json({ detail: "Invalid company search or page options." }, { status: 400 })
  }

  // The shared snapshot is already in rank order and must never be sorted in place.
  const reorder = sort !== "rank" || direction === "desc"
  const rows = !search && filter === "all" && !reorder ? companies : companies.filter(row => {
    if (filter === "brief" && !row.outreach_draft) return false
    if (filter === "website_unavailable" && row.website_check !== "Unavailable") return false
    return !search || matches(row, search)
  })
  if (reorder) {
    const sign = direction === "desc" ? -1 : 1
    rows.sort((a, b) => {
      if (sort === "name") return sign * a.name.localeCompare(b.name, "en")
      if (sort === "employees") return sign * (a.employee_count_exact - b.employee_count_exact)
      return sign * (a.rank - b.rank)
    })
  }
  return Response.json({
    records: rows.slice(offset, offset + limit).map(row => companyRecord(row, createdAt)),
    total: rows.length,
    limit,
    offset,
  })
}

const labels = {
  id: "OpenGTM ID", name: "Company Name", domain: "Domain", website: "Website",
  industry: "Industry", city: "City", country: "Country",
}

function csvCell(value) {
  let text = typeof value === "string" ? value : JSON.stringify(value) ?? ""
  // Quoting alone doesn't stop spreadsheets from evaluating formulas.
  if (/^(?:\s*[=+@-]|[\t\r\n])/.test(text)) text = "'" + text
  return `"${text.replaceAll('"', '""')}"`
}

function exportCSV(companies) {
  const fields = new Set()
  for (const row of companies) for (const key of Object.keys(row)) fields.add(key)
  fields.delete("id")
  const columns = ["id", ...Array.from(fields).sort()]
  const lines = [columns.map(key => csvCell(labels[key] ?? `company.${key}`)).join(",")]
  for (const row of companies) lines.push(columns.map(key => csvCell(row[key])).join(","))
  return new Response(lines.join("\r\n") + "\r\n", {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="opengtm-company.csv"',
    },
  })
}

export function records(ctx) {
  if (ctx.method !== "GET") return
  const path = ctx.url.pathname
  if (path === "/api/records/access") return Response.json({ can_write: false })
  if (path === "/api/records/company") return page(ctx)
  if (path === "/api/records/company/export") return exportCSV(ctx.companies)
  const match = /^\/api\/records\/company\/(company-[1-9]\d*)(\/history)?$/.exec(path)
  if (!match) return
  const row = ctx.companies.find(company => company.id === match[1])
  if (!row) return Response.json({ detail: "Company not found." }, { status: 404 })
  const record = companyRecord(row, ctx.createdAt)
  if (!match[2]) return Response.json(record)

  // The session imports one accepted snapshot, not a sequence of live checks.
  return Response.json(Object.entries(record.fields).map(([field, value], index) => ({
    id: index + 1,
    record_type: record.record_type,
    field,
    value,
    source,
    observed_at: record.updated_at,
    accepted: true,
  })))
}
