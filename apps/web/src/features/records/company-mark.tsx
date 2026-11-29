import { factText } from "./collection/facts"

const marks = import.meta.glob<string>("/src/assets/company-marks/*.png", { eager: true, query: "?url", import: "default" })

export function websiteObservation(fields: Record<string, unknown>): Record<string, unknown> {
  const value = fields.website_observation
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const observation = value as Record<string, unknown>
    if (observation.source_url === (fields.website || `https://${fields.domain}`)) return observation
  }
  return fields
}

export function CompanyMark({ fields }: { fields: Record<string, unknown> }) {
  const snapshot = websiteObservation(fields)
  const domain = factText(fields.domain).toLowerCase().replace(/^www\./, "")
  const cached = factText(snapshot.logo_data)
  const image = /^data:image\/png;base64,[A-Za-z0-9+/=]{1,48000}$/.test(cached) ? cached : marks[`/src/assets/company-marks/${domain}.png`]
  const name = factText(fields.name) || domain
  return <span className="records-avatar company-mark" data-image={!!image} aria-hidden="true">
    {image ? <img src={image} alt="" loading="lazy" /> : name.split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase() || "?"}
  </span>
}
