import type { ImportColumn, ImportColumnStats, ImportInspection, ImportProfile } from "@/lib/record-import"
import type { ImportResult, RecordKind } from "@/lib/records"
import { mappingGroup, mappingIssues, mappingWarnings, type MappingGroup } from "./mapping"

export function checkInspection(profile: ImportProfile, inspection: ImportInspection) {
  if (
    profile.rows !== inspection.rows ||
    profile.columns.size !== inspection.columns.length ||
    inspection.columns.some(({ name }) => !profile.columns.has(name))
  )
    throw new Error(
      "The inspected rows or columns differ from the selected file. Check the export and select it again."
    )
}

export function checkImportPlan(
  result: ImportResult,
  rows: number,
  mapping: Record<string, string>
) {
  const names = Object.keys(mapping)
  if (
    result.total !== rows ||
    names.length !== Object.keys(result.mapping).length ||
    names.some((name) => result.mapping[name] !== mapping[name])
  )
    throw new Error(
      result.preview
        ? "The preview doesn’t match your file and field choices. Validate again before importing."
        : "The receipt doesn’t match your file and field choices."
    )
}

export function customTarget(name: string, kind: RecordKind, mapping: Record<string, string>) {
  const used = new Set(Object.values(mapping))
  const base = `${kind}.source_${name.trim().replace(/\s+/g, "_")}`
  let target = base
  for (let i = 2; used.has(target); i++) target = `${base}_${i}`
  return target
}

export interface ImportPlan {
  fields: {
    column: ImportColumn
    index: number
    stats: ImportColumnStats
    target: string
    group: MappingGroup
    issue?: string
    ranges: boolean
    section: string
  }[]
  warnings: string[]
  custom: number
  ignored: number
  skippedValues: number
  markers: number
  conflicts: number
  blocked: boolean
}

export function planImport(
  profile: ImportProfile,
  inspection: ImportInspection,
  mapping: Record<string, string>
): ImportPlan {
  const { record_type: kind, columns } = inspection
  const issues = mappingIssues(columns, mapping, kind)
  let custom = 0, ignored = 0, skippedValues = 0, markers = 0, mappedValues = 0
  const fields = columns.map((column, index) => {
    const stats = profile.columns.get(column.name)!
    const target = mapping[column.name]
    const group = mappingGroup(target, kind)
    const issue = issues.get(column.name)
    const ranges = target === "company.employee_count_exact" && stats.ranges > 0
    if (!target) {
      ignored++
      skippedValues += stats.filled
    } else {
      if (!issue && group === "Custom") custom++
      mappedValues += stats.filled
      markers += stats.markers
    }
    const section = issue ? "Fix first"
      : target && (stats.markers || ranges) ? "Review values" : group
    return { column, index, stats, target, group, issue, ranges, section }
  })
  const warnings = mappingWarnings(
    columns.filter(({ name }) => profile.columns.get(name)!.filled > 0), mapping, kind
  )
  if (!mappedValues) warnings.unshift("Map at least one column with data to validate rows.")
  return {
    fields, warnings, custom, ignored, skippedValues, markers,
    conflicts: issues.size,
    blocked: !!issues.size || !mappedValues
  }
}

export interface ImportMatches {
  distinct: number
  shared: number[][]
}

// Use only the server's accepted record identities, never a name/domain heuristic.
export function summarizeMatches(result: ImportResult): ImportMatches {
  const byId = new Map<string, number | number[]>()
  const shared: number[][] = []
  for (const row of result.rows) {
    if (row.status !== "accepted") continue
    const previous = byId.get(row.id!)
    if (previous === undefined) byId.set(row.id!, row.row)
    else if (typeof previous === "number") {
      const rows = [previous, row.row]
      shared.push(rows)
      byId.set(row.id!, rows)
    } else previous.push(row.row)
  }
  return { distinct: byId.size, shared }
}

// Allow-list review metadata. Samples, cell values, IDs and server error text
// belong to the private source or the separate detailed row report.
export function migrationReview(
  kind: RecordKind,
  plan: ImportPlan,
  result: ImportResult,
  matches: ImportMatches
) {
  return {
    stage: result.preview ? "preview" : "receipt",
    record_type: kind,
    rows: result.total,
    accepted: result.imported,
    rejected: result.rejected,
    rejected_rows: result.rows.filter((row) => row.status === "rejected").map((row) => row.row),
    distinct_records: matches.distinct,
    rows_sharing_a_record: matches.shared,
    skipped_values: plan.skippedValues,
    mapping_warnings: plan.warnings,
    columns: plan.fields.map(({ column, target, group, stats, ranges }) => ({
      name: column.name,
      target,
      group,
      populated: stats.filled,
      precision_sensitive: column.precision_sensitive,
      possible_export_markers: stats.markers,
      first_marker_row: stats.firstMarker,
      ranges_in_exact_count: ranges ? stats.ranges : 0
    }))
  }
}
