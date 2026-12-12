import { factText, recordLocation } from "@/features/records/collection/facts"
import type { SharedRecord } from "@/lib/records"

// An intentionally narrow shortcut for new conversations on servers without a
// model. Existing chats, live research and instructions to take actions stay in chat.
export function isCompanySearch(text: string) {
  const request = text.replace(/[.!?,;]\s*do not send[.!?]?\s*$/i, "")
  return /^(?:find|show|list|search for)\b/i.test(request) &&
    (/\b(?:companies|businesses|firms|accounts)\b/i.test(request) || /\bsaved details (?:on|about|for) \S/i.test(request)) &&
    !/\b(?:live|online|web|internet|scrape|crawl|send|enroll|activate|email addresses|enrich|delete|remove|export|update|buy|pay|run|publish|launch)\b/i.test(request)
}

// Translate the search clause into visible filters. Matching happens on saved
// fields, never a generated answer. Missing fields cannot satisfy a constraint.
export function companySearch(text: string) {
  let clause = text.replace(/[\[\]]/g, "").replace(/\s+/g, " ").trim()
    .split(/(?:,|;|\.|\band\b)\s*(?:then\s+)?(?:research|draft|prepare|write|create|do not send)\b/i)[0]
    .replace(/[.,!?]+$/, "")
    .replace(/^(?:find|show|list|search for)\s+(?:me\s+)?(?:up to\s+)?/i, "")
    .replace(/^saved details (?:on|about|for) /i, "")
  const count = clause.match(/^(\d+)\s+/)
  const limit = count ? Math.min(100, Math.max(1, Number(count[1]))) : 10
  if (count) clause = clause.slice(count[0].length)
  const where = clause.match(/\b(?:based\s+)?in\s+(.+?)(?=\s+(?:that\s+are\s+)?hiring\b|$)/i)
  if (where) clause = clause.replace(where[0], " ")
  const hiring = clause.match(/\bhiring\b(.*)$/i)
  if (hiring) clause = clause.replace(hiring[0], "")
  const terms = clause.split(/\s+/).filter(word =>
    word && !/^(?:a|the|my|our|all|saved|companies|firms|businesses|accounts|that|are|with|and)$/i.test(word)
  )
  const role = hiring?.[1].trim() ?? ""
  return { terms, location: where?.[1].trim() ?? "", hiring: !!hiring, role, limit }
}

export type CompanySearch = ReturnType<typeof companySearch>

export function companySignal(record: SharedRecord) {
  const fields = record.fields
  return factText(fields.hiring_signals) || factText(fields.why_now)
}

function words(value: string) {
  return value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
}

export function matchesCompany(plan: CompanySearch, record: SharedRecord) {
  const f = record.fields
  const location = words(recordLocation(record) + " " + factText(f.location))
  if (plan.location && !(" " + location.join(" ") + " ").includes(" " + words(plan.location).join(" ") + " ")) return false
  const text = [f.name, f.domain, f.industry, f.sector, f.industry_tags, f.specialization, f.description, f.business_units, f.tags]
    .map(factText).join(" ").toLowerCase()
  if (!plan.terms.every(term => text.includes(term.toLowerCase()))) return false
  if (!plan.hiring) return true
  const signal = companySignal(record)
  if (!factText(f.hiring_signals) && !/\b(?:hiring|recruiting|job openings|open roles)\b/i.test(signal)) return false
  if (/\b(?:no|not|false|freeze|paused|stopped|halted|closed|suspended)\b/i.test(signal) || signal === "0") return false
  const roles = words(signal)
  return words(plan.role).every(term => roles.some(word => term === word ||
    term.replace(/s$/, "") === word.replace(/s$/, "") ||
    (/^engineer(?:s|ing)?$/.test(term) && /^engineer(?:s|ing)?$/.test(word))))
}
