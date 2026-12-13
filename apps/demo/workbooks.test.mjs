import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { workbooks } from "./workbooks.mjs"

const snapshot = new URL("../backend-go/internal/demoseed/global100.json", import.meta.url)
const companies = JSON.parse(readFileSync(snapshot, "utf8")).map(row => Object.freeze({ ...row, id: `company-${row.rank}` }))
const route = "/api/workbooks/global-100"
function request(suffix = "", method = "GET") {
  return workbooks({ method, url: new URL(`${route}${suffix}`, "https://demo.invalid"), companies, createdAt: 1796781600000 })
}

test("only the snapshot detail and CSV reads are routed", () => {
  for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
    assert.equal(request("", method), undefined)
    assert.equal(request("/export.csv", method), undefined)
  }
  for (const suffix of ["/run", "/columns", "/connector-runs", "-other", "/../", "/../other"]) {
    assert.equal(request(suffix), undefined)
  }
})

test("pinned ranks, stable selection IDs and evidence come from the same source row", async () => {
  const first = await request("?page=1&page_size=25").json()
  const last = await request("?page=4&page_size=25").json()
  assert.equal(first.has_more, true)
  assert.equal(last.has_more, false)
  assert.equal(last.rows[0].row_id, 76)
  assert.equal(last.rows.at(-1).data.name, companies[99].name)
  const amazon = first.rows[0]
  assert.equal(amazon.canonical_entity_id, "company-1")
  assert.equal(amazon.data.rank, amazon.row_id)
  const evidence = amazon.enrichments.description.research
  assert.equal(evidence.answer, companies[0].description)
  assert.deepEqual(evidence.citations.map(c => c.url), [companies[0].source_url, companies[0].research_source_url])
  assert.equal(evidence.citations[1].fetched_at, companies[0].research_checked_at)
  const website = first.rows[1].enrichments.description.research.citations.find(c => c.url === companies[1].website_final_url)
  assert.equal(website.quoted_text, companies[1].website_description)
  assert.equal(website.fetched_at, companies[1].website_checked_at)
})

test("search runs before paging and exporting, and unmatched searches stay empty", async () => {
  const matches = companies.filter(row => row.country === "Mainland China")
  const result = await request("?search=%20mainLAND+CHINA%20&page_size=2&page=2").json()
  assert.equal(result.total_rows, 100)
  assert.equal(result.query_total_rows, matches.length)
  assert.deepEqual(result.rows.map(row => row.row_id), matches.slice(2, 4).map(row => row.rank))
  const exported = await request("/export.csv?search=mainland+CHINA").text()
  assert.equal(exported.trimEnd().split("\r\n").length, matches.length + 1)
  assert.ok(exported.includes(matches.at(-1).name))
  const empty = await request("?search=no-such-company").json()
  assert.equal(empty.query_total_rows, 0)
  assert.deepEqual(empty.rows, [])
})

test("CSV selection spans pages and preserves quoted descriptions, URLs and rank order", async () => {
  const result = request("/export.csv?row_ids=26&row_ids=1")
  assert.match(result.headers.get("content-type"), /^text\/csv/)
  const lines = (await result.text()).trimEnd().split("\r\n")
  assert.equal(lines.length, 3)
  assert.ok(lines[1].startsWith('"1","Amazon"'))
  assert.ok(lines[1].includes(companies[0].research_source_url))
  assert.ok(lines[2].includes(`"${companies[25].description}"`))
})

test("invalid selections, unsupported views and ambiguous filters never widen exports", () => {
  for (const suffix of ["row_ids=", "row_ids=0", "row_ids=1&row_ids=101", "row_ids=1&row_ids=1", "search=Amazon&row_ids=2", "view_id=all", "search=a&search=b"]) {
    assert.equal(request(`/export.csv?${suffix}`).status, 400, suffix)
  }
  for (const suffix of ["page=0", "page=1.5", "page_size=101", "page_size=-1", `search=${"x".repeat(201)}`]) {
    assert.equal(request(`?${suffix}`).status, 400, suffix)
  }
})
