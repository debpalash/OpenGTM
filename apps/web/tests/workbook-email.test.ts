import { expect, test } from "bun:test"
import type { EnrichmentOverlay } from "../src/lib/workbook-api"
import { reviewWorkbookEmails, workbookEmailResult } from "../src/lib/workbook-email"

const email = { id: "find_email", type: "waterfall", target_field: "email" } as const
const verify = { id: "verify_email", type: "enrichment", target_field: "email_verify" } as const
const address = "info@example.test"
const found = { value: address, status: "complete", provider: "ddg_email" } as const

test("risky verifier results are shown and excluded from exports", () => {
  const risky = { status: "complete", value: "risky", verify_status: "risky" } as const
  expect(workbookEmailResult(verify, row(found, risky))?.label).toBe("Risky")
  const checked = { ...found, email_confidence: "verified", verify_status: "risky" } as const
  expect(reviewWorkbookEmails(email, [{ index: 0, original: row(checked) }]).csv()).toBeNull()
})

function row(find_email: EnrichmentOverlay, verify_email?: EnrichmentOverlay) {
  return { lead: {}, enrichments: verify_email ? { find_email, verify_email } : { find_email } }
}

test("the address, provider name and numeric confidence do not identify guesses or prove delivery", () => {
  const result = workbookEmailResult(email, row({ ...found,
    provenance: { source: "ddg_email", license: "scraped", confidence: 0.2 } }))
  expect(result?.label).toBe("No verdict")
  for (const email_confidence of ["found", "verified", "smtp_verified", "95"]) {
    expect(workbookEmailResult(email, row({ ...found, email_confidence }))?.tone).toBe("neutral")
  }
  expect(workbookEmailResult(email, row({ ...found, value: "a@example.test", email_confidence: "generic" }))?.label).toBe("Generic guess")
})

test("the provider's guess survives a mail check and never turns into a green personal match", () => {
  const guessed = { ...found, email_confidence: "generic" }
  for (const [verify_status, label, tone] of [
    ["valid", "Generic guess · Valid", "warning"],
    ["invalid", "Generic guess · Invalid", "danger"],
    ["catch_all", "Generic guess · Catch-all", "warning"],
    ["unknown", "Generic guess · Unknown", "warning"],
  ] as const) {
    expect(workbookEmailResult(email, row({ ...guessed, verify_status }))).toMatchObject({ label, tone })
  }
  const pattern = { ...found, email_confidence: "pattern_guess" }
  expect(workbookEmailResult(email, row(pattern))?.label).toBe("Pattern guess")
  expect(workbookEmailResult(email, row({ ...found, email_confidence: "pattern" }))?.label).toBe("Pattern")
})

test("row confidence, provider evidence and separate verify cells do not leak into each other", () => {
  const data = { email: address, email_confidence: "generic" }
  const result = { ...row(found, { status: "complete", value: "valid", verify_status: "valid" }), data }
  expect(workbookEmailResult({ type: "input", id: "work", lead_field: "email" }, result)?.label).toBe("Generic guess")
  expect(workbookEmailResult(email, result)?.label).toBe("No verdict")
  expect(workbookEmailResult(verify, result)?.label).toBe("Valid")
  expect(workbookEmailResult({ ...email, target_field: "phone" }, result)).toBeNull()
  expect(workbookEmailResult({ ...email, type: "formula" }, result)).toBeNull()
  expect(workbookEmailResult(email, { lead: data, enrichments: {} })).toBeNull()
})

test("only completed address cells with a verdict can show a positive check", () => {
  const checked = { ...found, verify_status: "valid" } as const
  expect(workbookEmailResult(email, row(checked))?.label).toBe("Valid")
  for (const status of ["error", "pending", "running", "skipped"] as const) {
    expect(workbookEmailResult(email, row({ ...checked, status }))).toBeNull()
  }
  for (const value of [null, "", "  ", { email: address }]) {
    expect(workbookEmailResult(email, row({ ...checked, value }))).toBeNull()
  }
})

test("a verify column can have a legacy scalar, conflicting evidence, or a no-value inconclusive result", () => {
  const scalar = { status: "complete", value: "catch_all" } as const
  expect(workbookEmailResult(verify, row(found, scalar))?.label).toBe("Catch-all")
  expect(workbookEmailResult(verify, row(found, { ...scalar, verify_status: "valid" }))?.label).toBe("Unknown")
  expect(workbookEmailResult(verify, row(found, { ...scalar, value: "valid", verify_status: "unknown" }))?.label).toBe("Unknown")
  const empty = { status: "error", value: null } as const
  expect(workbookEmailResult(verify, row(found, { ...empty, error: "email_inconclusive: greylisting" }))?.label).toBe("Unknown")
  expect(workbookEmailResult(verify, row(found, { ...empty, error: "no_email_to_verify" }))).toBeNull()
})

const verified = { ...found, email_confidence: "found", verify_status: "valid" } as const

function grid(cells: EnrichmentOverlay[]) {
  return cells.map((cell, index) => ({ index, original: row(cell) }))
}

test("a valid standalone check cannot promote a different cell, an input, or a lead fallback", () => {
  const data = { email: address, email_confidence: "verified", verify_status: "valid" }
  const original = { ...row(found, { status: "complete", value: "valid", verify_status: "valid" }), data }
  const scope = [{ index: 12, original }]
  expect(reviewWorkbookEmails(email, scope).groups.get("No verdict")).toEqual([12])
  expect(reviewWorkbookEmails(email, scope).csv()).toBeNull()
  expect(reviewWorkbookEmails(verify, scope).csv()).toBeNull()
  const checked = [{ index: 5, original: { ...row(verified), data } }]
  for (const type of ["input", "lead_field", "formula", "http", "output"] as const) {
    expect(reviewWorkbookEmails({ ...email, type, lead_field: "email" }, checked).csv()).toBeNull()
  }
  expect(reviewWorkbookEmails({ ...email, target_field: "phone" }, checked).csv()).toBeNull()
  expect(reviewWorkbookEmails({ ...email, id: "email" }, scope).csv()).toBeNull()
})

test("a positive mailbox check never overrides guess, risk or unclear source evidence", () => {
  for (const email_confidence of ["generic", "pattern", "pattern_guess", "role", "risky", "unknown",
    "unverified", "invalid", "95", "GENERIC", "", null, undefined]) {
    expect(reviewWorkbookEmails(email, grid([{ ...verified, email_confidence }])).csv()).toBeNull()
  }
  for (const verify_status of ["invalid", "catch_all", "unknown", null, undefined] as const) {
    expect(reviewWorkbookEmails(email, grid([{ ...verified, email_confidence: "smtp_verified", verify_status }])).csv()).toBeNull()
  }
  for (const status of ["error", "pending", "running", "skipped"] as const) {
    expect(reviewWorkbookEmails(email, grid([{ ...verified, status }])).csv()).toBeNull()
  }
  expect(reviewWorkbookEmails(email, grid([{ ...verified, error: "conflict" }])).csv()).toBeNull()
})

test("a verified CSV contains one safe address per line, no raw fields, and preserves the original spelling", () => {
  const value = "Ada.Example+sales@Example.test"
  const rows = grid([
    { ...verified, value, provider: "=private", email_confidence: "smtp_verified" },
    { ...verified, value: value.toLowerCase() },
    { ...verified, value: "no@example.test", verify_status: "invalid" },
    { ...verified, value: "jules@example.test", email_confidence: "verified" },
  ])
  const review = reviewWorkbookEmails({ ...email, type: "enrichment" }, rows)
  expect(review.groups.get("Duplicate")).toEqual([1])
  expect(review.groups.get("Verified")).toEqual([0, 3])
  expect(review.count).toBe(2)
  expect(review.csv()).toBe(`email\r\n${value}\r\njules@example.test\r\n`)
})

test("malformed, multi-address and spreadsheet payloads stay out even with a valid verdict", () => {
  const values = [
    null, "", " ", [address], { email: address }, "valid", "a@b", "a..b@example.test", "a@-example.test",
    "a@example.test,b@example.test", `${address}\r\n=1+2`, `${address}\n`, `"${address}"`, `\t${address}`,
    ` ${address}`, `${address} `, `=1+${address}`, `+${address}`, `-${address}`, `@${address}`, `＋${address}`,
    `${"a".repeat(65)}@example.test`,
  ]
  expect(reviewWorkbookEmails(email, grid(values.map(value => ({ ...verified, value })))).csv()).toBeNull()
})
