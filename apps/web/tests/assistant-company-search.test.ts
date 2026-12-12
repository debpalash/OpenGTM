import { expect, test } from "bun:test"
import { companySearch, isCompanySearch, matchesCompany } from "../src/components/chat-home/company-search"
import type { SharedRecord } from "../src/lib/records"

const prompt = "Find 50 SaaS companies hiring engineers in London, research them and prepare personalized outreach drafts."
const company = (fields: SharedRecord["fields"]): SharedRecord => ({
  record_type: "company", id: "c", version: 1, company_id: "c", person_id: null, employment_id: null,
  fields: { name: "Acme", industry: "SaaS", city: "London", why_now: "Hiring a platform engineer", ...fields }
})

test("saved search extracts the company criteria and drops follow-up instructions", () => {
  expect(isCompanySearch(prompt)).toBe(true)
  expect(companySearch(prompt)).toEqual({ limit: 50, terms: ["SaaS"], location: "London", hiring: true, role: "engineers" })
  expect(companySearch("Find 20 B2B companies in New York hiring software engineers"))
    .toEqual({ limit: 20, terms: ["B2B"], location: "New York", hiring: true, role: "software engineers" })
  expect(companySearch("show me 1000 companies").limit).toBe(100)
})

test("saved details can request a draft without authorizing other actions", () => {
  const query = "Find saved details on Amazon and prepare a personalized outreach draft. Do not send."
  expect(isCompanySearch(query)).toBe(true)
  expect(companySearch(query).terms).toEqual(["Amazon"])
  expect(isCompanySearch("Find saved details on Amazon and send them. Do not send.")).toBe(false)
  expect(isCompanySearch("Find saved details on Amazon and enroll them")).toBe(false)
})

test("all criteria must be present in saved fields", () => {
  const plan = companySearch(prompt)
  expect(matchesCompany(plan, company({}))).toBe(true)
  expect(matchesCompany(plan, company({ city: null, location: "London, UK", hiring_signals: "Engineering vacancies" }))).toBe(true)
  for (const missing of [
    { city: "York" }, { city: "Londonderry" }, { industry: null }, { why_now: "" }, { why_now: "Hiring accountants" },
    { why_now: "Not hiring engineers" }, { why_now: "Engineers presented at a conference" },
    { why_now: "", outreach_draft: "We hear you're hiring engineers" }
  ]) expect(matchesCompany(plan, company(missing))).toBe(false)
  expect(matchesCompany(companySearch("Find companies hiring"), company({ hiring_signals: "false" }))).toBe(false)
  expect(matchesCompany(companySearch("Find SaaS companies in London, UK"), company({
    country: "UK", industry: null, industry_tags: ["SaaS"]
  }))).toBe(true)
})

test("live discovery and actions stay in chat", () => {
  for (const query of ["Find companies online", "Find companies and send email", "Find people in London",
    "Find companies to enrich", "Find companies and delete them", "Show my pipeline", "Research a company"]) {
    expect(isCompanySearch(query)).toBe(false)
  }
})
