import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { records } from "./records.mjs"

const snapshot = new URL("../backend-go/internal/demoseed/global100.json", import.meta.url)
const companies = Object.freeze(JSON.parse(readFileSync(snapshot, "utf8"))
  .map(row => Object.freeze({ ...row, id: `company-${row.rank}` })))
const createdAt = Date.UTC(2026, 11, 1)

function request(path, method = "GET", rows = companies) {
  return records({ method, url: new URL(path, "https://demo.test/api/records/"), createdAt, companies: rows })
}

test("Amazon detail and sources preserve the saved brief, evidence, and import identity", async () => {
  const amazon = await request("company/company-1").json()
  assert.equal(amazon.id, "company-1")
  assert.equal(amazon.company_id, amazon.id)
  assert.equal(amazon.record_type, "company")
  assert.equal(amazon.fields.name, "Amazon")
  assert.equal(amazon.fields.outreach_draft, companies[0].outreach_draft)
  assert.match(amazon.fields.research_source_url, /^https:\/\/www\.aboutamazon\.com\//)
  assert.equal(amazon.fields.id, undefined)
  assert.deepEqual(amazon.external_ids, [{ source: "import:global-100-2026", external_id: "1" }])
  const history = await request("company/company-1/history").json()
  const brief = history.find(item => item.field === "outreach_draft")
  assert.equal(brief.source, amazon.external_ids[0].source)
  assert.equal(brief.accepted, true)
  assert.equal(brief.value, amazon.fields.outreach_draft)
  assert.equal(history.find(item => item.field === "research_source_url").value, amazon.fields.research_source_url)
  assert.equal(history.find(item => item.field === "source_url").value, amazon.fields.source_url)
})

test("filters and literal value search apply before sorting and pagination", async () => {
  const briefs = companies.filter(row => row.outreach_draft)
  const result = await request("company?filter=brief&sort=rank&direction=desc&offset=1&limit=2").json()
  assert.equal(result.total, briefs.length)
  assert.deepEqual(result.records.map(row => row.id), briefs.reverse().slice(1, 3).map(row => row.id))
  const search = await request("company?search=AMAZON.COM&filter=website_unavailable").json()
  assert.equal(search.records[0].id, "company-1")
  for (const query of ["revenue_usd_millions", "ama%25on", "ama_on"]) {
    assert.equal((await request(`company?search=${query}`).json()).total, 0)
  }
  const end = await request("company?offset=100").json()
  assert.equal(end.total, companies.length)
  assert.deepEqual(end.records, [])
})

test("independent views leave the shared ranking intact", async () => {
  const largest = await request("company?sort=employees&direction=desc&limit=1").json()
  assert.equal(largest.records[0].fields.employee_count_exact, Math.max(...companies.map(row => row.employee_count_exact)))
  const names = (await request("company?sort=name").json()).records.map(row => row.fields.name)
  assert.deepEqual(names, companies.map(row => row.name).sort((a, b) => a.localeCompare(b, "en")))
  const first = await request("company?limit=1").json()
  assert.equal(first.records[0].id, "company-1")
})

test("access denies writes; unsupported operations fall through to the Worker deny policy", async () => {
  assert.deepEqual(await request("access").json(), { can_write: false })
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    for (const path of ["company", "company/company-1", "company/export", "access"]) {
      assert.equal(request(path, method), undefined)
    }
  }
  for (const path of ["summary", "person", "company/workflow", "company/company-1/outreach", "company/company-1/history/extra"]) {
    assert.equal(request(path), undefined)
  }
  assert.equal(request("company/company-101").status, 404)
  assert.equal(request("company/company-101/history").status, 404)
  for (const query of ["offset=-1", "offset=1.2", "limit=0", "limit=501", "limit=NaN", "filter=unknown", "sort=id", "direction=left", `search=${"a".repeat(257)}`]) {
    assert.equal(request(`company?${query}`).status, 400, query)
  }
})

test("CSV covers the full snapshot and preserves sparse sources without executing formulas", async () => {
  const response = request("company/export")
  assert.match(response.headers.get("content-type"), /^text\/csv/)
  const csv = await response.text()
  assert.match(csv, /^"OpenGTM ID",/)
  assert.ok(csv.includes('"company.research_source_url"'))
  assert.ok(csv.includes(companies[0].research_source_url))
  assert.ok(csv.includes('"company-100",'))
  const unsafe = { ...companies[0], name: '  =A1,"formula"', city: "@SUM(A1)", state: "+1", industry: "-2" }
  const escaped = await request("company/export", "GET", [unsafe]).text()
  for (const cell of ['  =A1,""formula""', "@SUM(A1)", "+1", "-2"]) {
    assert.ok(escaped.includes(`"'${cell}"`))
  }
})
