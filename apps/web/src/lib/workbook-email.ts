import type { ColumnConfig, WorkbookLeadRow } from "./workbook-api"

type EmailColumn = Pick<ColumnConfig, "type" | "id" | "target_field" | "lead_field">
type EmailRow = Pick<WorkbookLeadRow, "data" | "lead" | "enrichments">

type EmailKind = "input" | "address" | "verdict" | null

export function workbookEmailKind(column: EmailColumn): EmailKind {
  const field = column.lead_field || column.id
  if (column.type === "lead_field" || column.type === "input") return field === "email" ? "input" : null
  if (column.type !== "enrichment" && column.type !== "waterfall") return null
  const target = column.target_field || field
  return target === "email" ? "address" : target === "email_verify" ? "verdict" : null
}

export type WorkbookEmailResult = {
  kind: "address" | "verdict"
  label: string
  tone: "neutral" | "warning" | "success" | "danger"
}

// A provider's description of how it found an address is not a verifier verdict.
// In particular, `pattern` can also mean a format match or a catch-all response.
function addressSource(confidence: unknown) {
  switch (confidence) {
    case "generic": return "Generic guess"
    case "pattern_guess": return "Pattern guess"
    case "pattern": return "Pattern"
    case "role": return "Role address"
    case "risky": return "Risky"
    default: return ""
  }
}

const verdicts = {
  valid: { kind: "verdict", label: "Valid", tone: "success" },
  invalid: { kind: "verdict", label: "Invalid", tone: "danger" },
  catch_all: { kind: "verdict", label: "Catch-all", tone: "warning" },
  risky: { kind: "verdict", label: "Risky", tone: "warning" },
  unknown: { kind: "verdict", label: "Unknown", tone: "neutral" },
} as const

function verdictFor(status: unknown) {
  return status === "valid" || status === "invalid" || status === "catch_all" || status === "risky" ? verdicts[status] : verdicts.unknown
}

/** Keep the evidence attached to its own cell. A separate verification column
 * may have checked a different address, even when there's only one email now. */
export function workbookEmailResult(column: EmailColumn, row: EmailRow): WorkbookEmailResult | null {
  const kind = workbookEmailKind(column)
  if (!kind) return null
  if (kind === "input") {
    const record = row.data || row.lead
    const label = addressSource(record.email_confidence)
    return label && record.email ? { kind: "address", label, tone: "warning" } : null
  }
  const cell = row.enrichments?.[column.id]
  if (!cell) return null

  if (kind === "verdict") {
    // Inconclusive checks are error cells with no value, not fills. Keep the
    // original error (including any setup link) available alongside the label.
    if (cell.status === "error" && (cell.verify_status === "unknown" || cell.error?.startsWith("email_inconclusive:"))) {
      return verdicts.unknown
    }
    if (cell.status !== "complete" || !cell.value) return null
    if (cell.verify_status != null && cell.verify_status !== cell.value) return verdicts.unknown
    return verdictFor(cell.value)
  }

  if (cell.status !== "complete" || typeof cell.value !== "string" || !cell.value.trim()) return null
  const source = addressSource(cell.email_confidence)
  const verdict = cell.verify_status == null ? null : verdictFor(cell.verify_status)
  const label = source && verdict ? `${source} · ${verdict.label}` : source || verdict?.label || "No verdict"
  const tone = source && verdict !== verdicts.invalid ? "warning" : verdict?.tone ?? "neutral"
  return { kind: "address", label, tone }
}

// A conservative, single-mailbox CSV subset. Don't "fix" an address after it
// was checked. Exclude formula prefixes, delimiters, quotes and control chars.
const csvMailbox = /^[a-z0-9_][a-z0-9_+'%-]*(?:\.[a-z0-9_+'%-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i

function reviewCell(kind: EmailKind, columnId: string, row: EmailRow) {
  if (kind === "input") {
    const record = row.data || row.lead
    if (!record.email) return "No result"
    return addressSource(record.email_confidence) ? "Guess or risk" : "No verdict"
  }
  if (kind !== "address") return "No address result"
  const cell = row.enrichments?.[columnId]
  if (!cell || cell.status !== "complete" || cell.error || !cell.value) return "No result"
  if (cell.verify_status === "invalid") return "Invalid"
  if (cell.verify_status === "catch_all") return "Catch-all"
  if (cell.verify_status === "risky") return "Guess or risk"
  if (addressSource(cell.email_confidence)) return "Guess or risk"
  if (cell.verify_status == null) return "No verdict"
  if (cell.verify_status !== "valid") return "Unknown verdict"
  // Older overlays may have lost the discovery tag, including on guesses.
  const source = cell.email_confidence
  if (source !== "found" && source !== "verified" && source !== "smtp_verified") return "Unclear source"
  const value: unknown = cell.value
  if (typeof value !== "string" || value.length > 254 || value.indexOf("@") > 64 || !csvMailbox.test(value)) {
    return "Unsupported format"
  }
  return { address: value }
}

/** Review one visible column. The caller supplies only in-scope grid rows;
 * their original indices match the row numbers even after a local sort. */
export function reviewWorkbookEmails(column: EmailColumn, rows: readonly { index: number; original: EmailRow }[]) {
  const kind = workbookEmailKind(column)
  const groups = new Map<string, number[]>()
  const verified = new Map<string, string>()
  for (const { index, original } of rows) {
    const result = reviewCell(kind, column.id, original)
    let reason: string
    if (typeof result === "string") reason = result
    else {
      const key = result.address.toLowerCase()
      if (verified.has(key)) reason = "Duplicate"
      else {
        verified.set(key, result.address)
        reason = "Verified"
      }
    }
    const group = groups.get(reason)
    if (group) group.push(index)
    else groups.set(reason, [index])
  }
  return {
    groups,
    count: verified.size,
    csv: () => verified.size ? `email\r\n${[...verified.values()].join("\r\n")}\r\n` : null,
  }
}
