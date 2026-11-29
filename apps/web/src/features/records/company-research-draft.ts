import { factText, safeExternalURL } from "./collection/facts"

function briefText(value: unknown, limit: number): string {
  if (Array.isArray(value)) value = value.slice(0, 5)
  const text = factText(value).replace(/\s+/g, " ")
  return text.length > limit ? text.slice(0, limit - 1).trimEnd() + "…" : text
}

function publicSource(value: unknown): URL | null {
  if (typeof value !== "string" || value.length > 400 || /\s/.test(value)) return null
  const href = safeExternalURL(value)
  if (!href) return null
  const url = new URL(href)
  // The editable prompt can be sent to a configured provider. Use company websites and public references.
  if (!url.hostname.includes(".") || /(?:^|\.)(?:localhost|local|internal|test)$/i.test(url.hostname) ||
      /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) ||
      [...url.searchParams.keys()].some(key => /token|secret|signature|password|auth|credential|api[_-]?key|^sig$|^key$/i.test(key))) return null
  url.hash = ""
  return url
}

function savedDate(value: unknown): string {
  if (typeof value !== "string") return ""
  if (/^\d{4}(?:-(?:0[1-9]|1[0-2]))?$/.test(value)) return value
  if (!/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value) || !Number.isFinite(Date.parse(value))) return ""
  const day = value.slice(0, 10)
  const date = new Date(day + "T00:00:00Z")
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day) ? day : ""
}

/** Only explicitly selected, saved company fields enter a draft. */
export function companyResearchDraft(fields: Record<string, unknown>): string {
  const rawDomain = briefText(fields.domain || fields.registered_domain, 254)
  const domain = publicSource(`https://${rawDomain}`)?.hostname || publicSource(fields.website)?.hostname || ""
  const company = briefText(fields.name, 100) || domain || "this company"
  const location = [fields.city, fields.state, fields.country].map(part => briefText(part, 52)).filter(Boolean).join(", ")
  const signal = briefText(fields.why_now, 220)
  const units = briefText(fields.business_units, 150)
  const facts = [
    ["Domain", domain],
    ["Industry", briefText(fields.industry, 100) || briefText(fields.sector, 100)],
    ["Location", location || briefText(fields.location, 140)],
    ["Employees", briefText(fields.employee_count_exact ?? fields.employee_count, 32)],
    ["Company description", briefText(fields.description, 240)],
    ["Business units", units],
    ["Company source", publicSource(fields.source_url)?.href],
    ["Research source", publicSource(fields.research_source_url)?.href],
    ["Research checked", savedDate(fields.research_checked_at)],
    ["Reported signal", signal],
    ["Signal date", signal && savedDate(fields.why_now_date)],
    ["Signal source", signal && publicSource(fields.why_now_source_url)?.href],
  ].filter(([, value]) => value)
  if (!facts.length) return `What are three first-call questions for ${company}? What should I verify before the call?`
  const coordination = units ? `coordination across ${units}` : "how their teams coordinate work"
  return `I am a vendor meeting a manager at ${company}. Write three first-call questions for this manager: one about ${coordination}, one about an operational challenge to verify, and one about measuring project success. Use these saved facts.\n\n` +
    facts.map(([label, value]) => `${label}: ${value}`).join("\n")
}
