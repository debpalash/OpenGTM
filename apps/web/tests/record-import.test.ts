import { afterEach, expect, test } from "bun:test"
import {
  inspectRecordImport,
  profileImport,
  readImportFile,
  recordImportAPI,
  fetchImportReceipt,
  validateImportResult,
  validateImportInspection,
  ImportRequestError,
  type ImportColumn,
  type ImportInspection
} from "../src/lib/record-import"
import {
  checkImportPlan,
  checkInspection,
  customTarget,
  migrationReview,
  planImport,
  summarizeMatches
} from "../src/features/records/import/preflight"
import {
  mappingGroup,
  mappingIssues,
  mappingWarnings
} from "../src/features/records/import/mapping"
import {
  encodeImportDraft,
  readImportDraft
} from "../src/features/records/import/recovery"

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})
const column = (name: string, target: string): ImportColumn => ({
  name,
  target,
  match: "matched",
  precision_sensitive: false,
  samples: []
})
const receipt = {
  preview: false,
  replayed: false,
  total: 2,
  imported: 1,
  rejected: 1,
  mapping: { Name: "company.name" },
  warnings: [],
  rows: [
    { row: 1, status: "accepted", id: "company-1" },
    { row: 2, status: "rejected", error: "identity conflict" }
  ]
}

test("file decoding preserves UTF-8 CSV data and rejects damaged or empty inputs", async () => {
  const csv = 'Name,ID\r\n"Río, Co",00001234\r\n'
  expect(await readImportFile(new File(["\ufeff", csv], "rows.csv"))).toBe(csv)
  await expect(readImportFile(new File([new Uint8Array([0xff])], "broken.csv"))).rejects.toThrow("UTF-8")
  await expect(readImportFile(new File([" \n"], "empty.csv"))).rejects.toThrow("containing records")
})

test("the local scan handles quoted CSV records and finds loss beyond the sample window", () => {
  const profile = profileImport(
    'Company,Notes,Employees\r\n"Río,\r\nCo","""quoted""",8\r\n\r\nB,,2\r\nC,actual,3\r\nD,[object Object],10–20\r\nE,#REF!,500+\r\n',
    false
  )
  expect(profile.rows).toBe(5)
  expect(profile.columns.get("Notes")).toMatchObject({ filled: 4, firstMarker: 4, markers: 2 })
  expect(profile.columns.get("Employees")?.ranges).toBe(2)
  expect(profileImport('Name\n""\n\nOne', false).rows).toBe(2)
  expect(profileImport("Name;Domain\nAtlas;atlas.test", false).possibleDelimiterMismatch).toBe(true)
  expect(profileImport("Name,Domain\nAtlas,", false).emptyColumns).toBe(1)
  expect(() => profileImport("Name,Name\nA,B", false)).toThrow("Column 2 repeats")
  expect(() => profileImport("Name,Domain\nA", false)).toThrow("Data row 1")
  expect(() => profileImport('Name\n"unclosed', false)).toThrow("quotes")
})

test("sparse JSON counts false and zero, not missing or null; empty IDs cannot mask a warning", () => {
  const profile = profileImport(
    '[{"__proto__":false,"ID":null},{"__proto__":0},{"Late":{"nested":true},"ID":""}]',
    true
  )
  const inspection: ImportInspection = {
    record_type: "company", rows: 3,
    columns: [column("__proto__", "company.flag"), column("ID", "external_id"), column("Late", "company.details")]
  }
  const mapping = { ["__proto__"]: "", ID: "external_id", Late: "company.details" }
  const plan = planImport(profile, inspection, mapping)
  expect(plan.skippedValues).toBe(2)
  expect(plan.custom).toBe(1)
  expect(plan.warnings[0]).toContain("No stable ID")
  expect(planImport(profile, inspection, { ...mapping, Late: "" }).blocked).toBe(true)
  expect(() => checkInspection(profile, { ...inspection, rows: 4 })).toThrow("differ")
  expect(() => checkInspection(profile, {
    ...inspection, columns: [inspection.columns[0], inspection.columns[1], column("Other", "company.details")]
  })).toThrow("differ")
})

test("custom destinations avoid occupied names; stale row counts and field choices fail closed", () => {
  expect(customTarget("Work Email", "person", {
    "Work Email": "person.email", Other: "person.source_Work_Email", Another: "person.source_Work_Email_2"
  })).toBe("person.source_Work_Email_3")
  const preview = { ...receipt, preview: true }
  expect(() => checkImportPlan(preview, 1, receipt.mapping)).toThrow("preview")
  expect(() => checkImportPlan(preview, 2, { Name: "" })).toThrow("preview")
  expect(() => checkImportPlan(receipt, 2, { ...receipt.mapping, Other: "" })).toThrow("receipt")
})

test("migration reviews identify only shared accepted records and exclude samples, IDs and server text", () => {
  const profile = profileImport("Domain,Notes\none.test,x\none.test,\ntwo.test,#REF!\none.test,x", false)
  const inspection: ImportInspection = {
    record_type: "company", rows: 4,
    columns: [
      { ...column("Domain", "company.domain"), samples: [{ row: 1, value: "one.test", truncated: false }] },
      column("Notes", "company.Notes")
    ]
  }
  const mapping = { Domain: "company.domain", Notes: "" }
  const plan = planImport(profile, inspection, mapping)
  const preview = {
    preview: true, replayed: false, total: 4, imported: 3, rejected: 1,
    mapping, warnings: ["confidential warning"],
    rows: [
      { row: 1, status: "accepted", id: "private-record" },
      { row: 2, status: "accepted", id: "private-record" },
      { row: 3, status: "rejected", error: "confidential row error" },
      { row: 4, status: "accepted", id: "private-record" }
    ]
  }
  const review = migrationReview("company", plan, preview, summarizeMatches(preview))
  expect(review).toMatchObject({
    stage: "preview", distinct_records: 1, rows_sharing_a_record: [[1, 2, 4]],
    rejected_rows: [3], skipped_values: 3
  })
  expect(review.columns[1]).toMatchObject({ group: "Ignored", populated: 3, possible_export_markers: 1 })
  expect(JSON.stringify(review)).not.toMatch(/one\.test|private-record|confidential|#REF!/)
})

test("ambiguous suggestions identify both columns without silently ignoring source values", () => {
  const columns = [
    column("Company", "company.name"),
    column("Name", "company.name"),
    column("Email", "person.email")
  ]
  const issues = mappingIssues(columns, {}, "company")
  expect(issues.get("Company")).toContain("Name")
  expect(issues.get("Name")).toContain("Company")
  expect(issues.get("Email")).toContain("cannot write")
  expect(
    mappingIssues(columns, { Name: "company.legal_name", Email: "" }, "company")
      .size
  ).toBe(0)
  expect(
    mappingIssues(
      columns,
      { Company: "", Name: "custom", Email: "" },
      "company"
    ).get("Name")
  ).toContain("Use company.field")
})

test("mapping ownership separates custom, employment and ignored fields and warns about identifiers", () => {
  expect(mappingGroup("company_id", "person")).toBe("Company")
  expect(mappingGroup("external_id", "person")).toBe("Person")
  expect(mappingGroup("employment.title", "person")).toBe("Employment")
  expect(mappingGroup("company.territory", "person")).toBe("Custom")
  expect(mappingGroup("", "person")).toBe("Ignored")
  expect(
    mappingWarnings(
      [column("Name", "person.full_name"), column("Title", "employment.title")],
      {},
      "person"
    )
  ).toHaveLength(2)
  expect(
    mappingWarnings(
      [column("Email", "person.email"), column("Company", "company.domain")],
      {},
      "person"
    )
  ).toEqual([])
})

test("inspection and preview transmit raw numeric JSON identically without a JavaScript number round-trip", async () => {
  const calls: string[] = []
  globalThis.fetch = (async (url, options) => {
    calls.push(String(options?.body))
    return String(url).endsWith("/inspect")
      ? Response.json({
          record_type: "company",
          rows: 2,
          columns: [column("ID", "external_id")]
        })
      : Response.json({ ...receipt, preview: true })
  }) as typeof fetch
  const request = {
    record_type: "company" as const,
    source: "clay:exact",
    idempotency_key: "same-key"
  }
  const raw = '[{"ID":9007199254740993},{"ID":"0000000000000012"}]'
  await inspectRecordImport(request, raw)
  await recordImportAPI(request, true, raw)
  expect(calls).toHaveLength(2)
  for (const body of calls) {
    expect(body).toContain(raw)
    expect(body).toContain('"idempotency_key":"same-key"')
  }
})

test("malformed success responses cannot become import receipts", () => {
  expect(validateImportResult(receipt, false).rejected).toBe(1)
  for (const bad of [
    null,
    { ...receipt, preview: true },
    { ...receipt, imported: 2 },
    { ...receipt, rows: [receipt.rows[0], receipt.rows[0]] },
    { ...receipt, rows: [{ row: 1, status: "accepted" }, receipt.rows[1]] },
    { ...receipt, warnings: [null] }
  ])
    expect(() => validateImportResult(bad, false)).toThrow(
      "receipt could not be verified"
    )
})

test("source inspection rejects wrong record kind, duplicate columns and unsafe samples", () => {
  const valid = {
    record_type: "company",
    rows: 1,
    columns: [
      {
        ...column("ID", "external_id"),
        samples: [{ row: 1, value: "9007199254740993", truncated: false }]
      }
    ]
  }
  expect(
    validateImportInspection(valid, "company").columns[0].samples[0].value
  ).toBe("9007199254740993")
  for (const bad of [
    { ...valid, record_type: "person" },
    { ...valid, columns: [] },
    { ...valid, columns: [{ ...valid.columns[0], match: ["matched"] }] },
    { ...valid, columns: [...valid.columns, ...valid.columns] },
    {
      ...valid,
      columns: [
        {
          ...valid.columns[0],
          samples: [{ row: 2, value: "wrong row", truncated: false }]
        }
      ]
    }
  ])
    expect(() => validateImportInspection(bad, "company")).toThrow(
      "could not be verified"
    )
})

test("uncertain writes retain their key and receipt recovery reads once without replaying a mutation", async () => {
  const paths: string[] = [],
    bodies: string[] = []
  globalThis.fetch = (async (url, options) => {
    paths.push(String(url))
    bodies.push(String(options?.body ?? ""))
    if (options?.method === "POST") throw new TypeError("Response lost")
    return Response.json(receipt)
  }) as typeof fetch
  const request = {
    record_type: "company" as const,
    source: "clay:one",
    idempotency_key: "persistent-key",
    csv: "Name\nA\n"
  }
  await expect(recordImportAPI(request, false)).rejects.toThrow("Response lost")
  const result = await fetchImportReceipt(request.idempotency_key)
  expect(result.replayed).toBe(true)
  expect(paths).toEqual([
    "/api/record-imports",
    "/api/record-imports/persistent-key"
  ])
  expect(bodies[0]).toContain('"idempotency_key":"persistent-key"')
  expect(bodies[1]).toBe("")
})

test("missing receipts remain unknown and known write refusals are distinguished from server errors", async () => {
  globalThis.fetch = (async () =>
    Response.json({ detail: "No receipt" }, { status: 404 })) as typeof fetch
  await expect(fetchImportReceipt("unknown")).rejects.toThrow(
    "may still be running"
  )
  expect(new ImportRequestError(422, "bad row").outcome).toBe("refused")
  expect(new ImportRequestError(503, "offline").outcome).toBe("unknown")
  expect(new ImportRequestError(409, "different payload").outcome).toBe(
    "unknown"
  )
})

test("recovery stores only bounded metadata and preserves exact mappings including ignored columns", () => {
  const draft = {
    key: "batch-key",
    hash: "a".repeat(64),
    filename: "clay.csv",
    source: "clay:prospects",
    mapping: { ID: "external_id", Name: "company.name", Ignore: "" }
  }
  expect(readImportDraft(encodeImportDraft(draft))).toEqual(draft)
  expect(
    readImportDraft(JSON.stringify({ ...draft, mapping: { Name: null } }))
  ).toBeNull()
  expect(
    readImportDraft(JSON.stringify({ ...draft, hash: "wrong" }))
  ).toBeNull()
  expect(() =>
    encodeImportDraft({ ...draft, mapping: { name: "x".repeat(66000) } })
  ).toThrow("Reload recovery is unavailable")
  expect(readImportDraft("unparseable")).toBeNull()
})
