import type { DestinationType } from "@/lib/api"
const knownTypes = new Set([
  "webhook",
  "hubspot",
  "salesforce",
  "attio",
  "warehouse_http",
  "meta_ads",
  "google_ads",
  "linkedin_ads",
  "instantly",
  "smartlead",
  "heyreach",
  "lemlist",
  "google_sheets",
  "airtable",
  "slack"
])
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)
const identifiers = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((v) => typeof v === "string" && /^[a-z][a-z0-9_]*$/.test(v)) &&
  new Set(value).size === value.length

// The Go catalog treats naive ISO timestamps as UTC, not browser-local time.
// Reject calendar overflow (Date.parse accepts February 30) and retain the
// server's microsecond precision when comparing the validity boundaries.
export function certificationTime(value: string): number {
  const match = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d)(?::(\d\d)(?::(\d\d)(?:[.,](\d+))?)?)?(?:Z|([+-])(\d\d)(?::?(\d\d)(?::?(\d\d)(?:\.\d+)?)?)?)?)?$/.exec(value)
  if (!match || value.startsWith("0000")) return NaN
  const [, date, h = "00", m = "00", s = "00", fraction = "", sign, zh = "0", zm = "0", zs = "0"] = match
  const time = Date.parse(`${date}T${h}:${m}:${s}Z`)
  if (
    !Number.isFinite(time) ||
    !new Date(time).toISOString().startsWith(date!) ||
    +zh > 23 || +zm > 59 || +zs > 59
  ) return NaN
  const offset = (+zh * 3600 + +zm * 60 + +zs) * (sign === "-" ? -1 : 1)
  return time - offset * 1000 + Number(fraction.slice(0, 6).padEnd(6, "0")) / 1000
}

function safeEvidence(value: unknown): boolean {
  if (
    typeof value !== "string" ||
    !/^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value) ||
    /[\s\\\p{Cc}\p{Cf}]/u.test(value) ||
    !URL.canParse(value)
  ) return false
  const url = new URL(value)
  return !!url.hostname && !url.username && !url.password
}

// Signature, build binding and individual check results are verified by Go.
// Only the public projection is available here, including on cache reads.
function currentCertificate(c: unknown, now: number): boolean {
  if (
    !object(c) ||
    c.mode !== "controlled_live" ||
    typeof c.build_sha !== "string" || !c.build_sha || /[\s\p{Cc}\p{Cf}]/u.test(c.build_sha) ||
    typeof c.validation_run_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(c.validation_run_id) ||
    typeof c.evidence_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(c.evidence_sha256) ||
    !safeEvidence(c.evidence_url) ||
    typeof c.validated_at !== "string" || typeof c.expires_at !== "string"
  ) return false
  const start = certificationTime(c.validated_at)
  const end = certificationTime(c.expires_at)
  return start <= now && now < end && end - start <= 92 * 86_400_000
}

const crmChecks = ["authentication", "external_write", "idempotency", "retry_recovery", "tenant_isolation"]
const inboundChecks = [...crmChecks, "conflict_policy", "inbound_reconciliation"]

export class DestinationCertificateError extends Error {
  constructor() {
    super("Destination certification is invalid or out of date. Ask an admin to check this build’s evidence.")
  }
}

export function validateDestinationCatalog(value: unknown, now = Date.now()): DestinationType[] {
  const invalid = () => new Error("Destination availability could not be verified. Try the catalog again.")
  if (!object(value) || !Array.isArray(value.types)) throw invalid()
  const ids = new Set<string>()
  for (const entry of value.types) {
    if (
      !object(entry) ||
      typeof entry.id !== "string" ||
      !knownTypes.has(entry.id) ||
      ids.has(entry.id) ||
      typeof entry.category !== "string" ||
      !["activation", "crm", "warehouse", "ads", "sequencer"].includes(entry.category) ||
      (entry.maturity !== "beta" && entry.maturity !== "supported") ||
      !identifiers(entry.capabilities) ||
      !identifiers(entry.required_checks)
    ) throw invalid()
    const crm = ["hubspot", "salesforce", "attio"].includes(entry.id)
    if (crm !== (entry.category === "crm")) throw invalid()
    if (crm) {
      const inbound = entry.id !== "attio"
      if (
        !entry.capabilities.includes("outbound") ||
        entry.capabilities.includes("inbound") !== inbound ||
        entry.capabilities.length !== (inbound ? 2 : 1)
      ) throw invalid()
      const checks = entry.required_checks
      if (entry.maturity === "supported" &&
          !(inbound ? inboundChecks : crmChecks).every((check) => checks.includes(check)))
        throw new DestinationCertificateError()
    }
    if (
      entry.maturity === "beta"
        ? entry.certification !== null
        : !currentCertificate(entry.certification, now)
    ) throw new DestinationCertificateError()
    ids.add(entry.id)
  }
  return value.types as DestinationType[]
}

export function currentDestinationType(types: DestinationType[] | undefined, id: string, now = Date.now()) {
  const type = types?.find((item) => item.id === id)
  if (!type) return
  if (type.maturity === "beta" && type.certification === null) return type
  if (type.maturity === "supported" && currentCertificate(type.certification, now)) return type
}

// Refresh even if the dialog stays open. Browser timers are signed 32-bit.
export function catalogRefreshDelay(types: DestinationType[], now = Date.now()) {
  let expiry = Infinity
  for (const type of types) {
    if (type.certification)
      expiry = Math.min(expiry, certificationTime(type.certification.expires_at))
  }
  return expiry === Infinity ? false : Math.max(1, Math.min(Math.ceil(expiry - now), 2_147_483_647))
}
