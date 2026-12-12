import { useId, useState } from "react"
import { Button, Input } from "@/design-system/primitives"
import type { ImportProfile } from "@/lib/record-import"
import type { RecordKind } from "@/lib/records"
import { importTargets, MAPPING_GROUPS } from "./mapping"
import { customTarget, type ImportPlan } from "./preflight"

const sections = ["Fix first", "Review values", ...MAPPING_GROUPS]

export function ColumnMapping({
  profile,
  plan,
  mapping,
  kind,
  disabled,
  onChange
}: {
  profile: ImportProfile
  plan: ImportPlan
  mapping: Record<string, string>
  kind: RecordKind
  disabled: boolean
  onChange: (name: string, value: string) => void
}) {
  const id = useId(),
    [search, setSearch] = useState("")
  // Keep inputs in place while typing. Regroup only on an explicit action;
  // moving a keyed row between parent sections otherwise destroys its focus.
  const [groups, setGroups] = useState(() => plan.fields.map((field) => field.section))
  const needsRegroup = plan.fields.some((field) => groups[field.index] !== field.section)
  const query = search.toLocaleLowerCase()
  const visible = query ? plan.fields.filter(({ column, target }) =>
    `${column.name} ${target}`.toLocaleLowerCase().includes(query)
  ) : plan.fields
  return (
    <section className="import-column-task" aria-label="Column mapping">
      <div className="record-import-section">
        <h2>Match your columns</h2>
        <p>Custom fields keep unrecognized columns. Skip a column to leave it out.</p>
      </div>
      <div className="import-mapping-summary">
        <span>
          {profile.rows.toLocaleString()} {profile.rows === 1 ? "row" : "rows"} ·{" "}
          {plan.fields.length} {plan.fields.length === 1 ? "column" : "columns"} ·{" "}
          {plan.custom} custom · {plan.ignored} skipped
        </span>
        <span
          role="status"
          className={plan.blocked ? "import-mapping-issue" : undefined}
        >
          {plan.conflicts
            ? `${plan.conflicts} ${plan.conflicts === 1 ? "column needs" : "columns need"} attention`
            : plan.blocked ? "No mapped data" : "Ready to validate"}
        </span>
      </div>
      <div className="import-mapping-tools">
        <label className="import-mapping-search">
          <span className="sr-only">Find a source column or target field</span>
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Find a column…"
            type="search"
          />
        </label>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || !needsRegroup}
          onClick={() => setGroups(plan.fields.map((field) => field.section))}
        >
          Regroup fields
        </Button>
      </div>
      <datalist id={`${id}-targets`}>
        {importTargets(kind).map((target) => (
          <option key={target} value={target} />
        ))}
      </datalist>
      {plan.warnings.map((warning) => (
        <p key={warning} className="record-import-warning">
          {warning}
        </p>
      ))}
      {sections.map((group) => {
        const columns = visible.filter((field) => groups[field.index] === group)
        if (!columns.length) return null
        return (
          <section
            key={group}
            className="import-mapping-group"
            aria-label={`${group} mappings`}
          >
            <h3>
              {group === "Fix first" && !columns.some((field) => field.issue) ? "Resolved" : group}
              <span>{columns.length}</span>
            </h3>
            {columns.map(({ index, column, target, stats, group: owner, issue, ranges }) => {
              const changed = target !== column.target
              return (
                <div className="import-mapping-row" key={column.name}>
                  <div className="import-source-column">
                    <strong>{column.name}</strong>
                    <span className="import-match-kind">
                      {!target
                        ? "Ignored"
                        : changed
                          ? "Your mapping"
                          : {
                              matched: "Recognized header",
                              explicit: "Explicit field",
                              custom: "Custom field",
                              chosen: "Saved mapping"
                            }[column.match]}
                      {" · "}{stats.filled.toLocaleString()} filled
                      {column.precision_sensitive ? " · Long number" : ""}
                    </span>
                    {column.samples.length > 0 && (
                      <>
                        <code className="import-source-preview">
                          {column.samples[0].value || "(empty)"}
                          {column.samples[0].truncated ? "…" : ""}
                        </code>
                        <details>
                          <summary>
                            Source samples
                          </summary>
                          {column.samples.map((sample) => (
                            <p key={sample.row}>
                              <span>Row {sample.row}</span>
                              <code>
                                {sample.value || "(empty)"}
                                {sample.truncated ? "…" : ""}
                              </code>
                            </p>
                          ))}
                        </details>
                      </>
                    )}
                  </div>
                  <div className="import-target-column">
                    <label htmlFor={`${id}-${index}`}>
                      OpenGTM field · {owner}
                      <span className="sr-only"> for {column.name}</span>
                    </label>
                    <Input
                      id={`${id}-${index}`}
                      aria-label={`Map ${column.name}`}
                      aria-invalid={!!issue}
                      aria-describedby={
                        issue ? `${id}-${index}-error` : undefined
                      }
                      list={`${id}-targets`}
                      value={target}
                      placeholder="Ignore column"
                      disabled={disabled}
                      onChange={(event) =>
                        onChange(column.name, event.target.value)
                      }
                    />
                    {issue && (
                      <p
                        id={`${id}-${index}-error`}
                        className="import-mapping-issue"
                      >
                        {issue}
                      </p>
                    )}
                    {ranges && (
                      <p className="import-value-warning">
                        {stats.ranges} size {stats.ranges === 1 ? "range" : "ranges"} in an exact count.
                      </p>
                    )}
                    {target && stats.markers > 0 && (
                      <p className="import-value-warning">
                        {stats.markers} possible export {stats.markers === 1 ? "error" : "errors"} from row {stats.firstMarker}. Re-export the original values or skip.
                      </p>
                    )}
                    <div className="import-field-actions">
                      {ranges && (
                        <Button size="sm" variant="outline" disabled={disabled}
                          onClick={() => onChange(column.name, "company.company_size")}>
                          Use company size
                        </Button>
                      )}
                      {(issue || !target) && (
                        <Button size="sm" variant="outline" disabled={disabled}
                          aria-label={`Keep ${column.name} as custom`}
                          onClick={() => onChange(column.name, customTarget(column.name, kind, mapping))}>
                          Keep as custom
                        </Button>
                      )}
                      {changed && (
                        <Button size="sm" variant="ghost" disabled={disabled}
                          aria-label={`Restore ${column.name}`}
                          onClick={() => onChange(column.name, column.target)}>
                          Restore
                        </Button>
                      )}
                      {target && (
                        <Button size="sm" variant="ghost" disabled={disabled}
                          aria-label={`Skip ${column.name}`}
                          onClick={() => onChange(column.name, "")}>
                          Skip
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </section>
        )
      })}
      {!visible.length && (
        <p className="record-import-hint">
          No matches. Clear the search.
        </p>
      )}
      <p className="record-import-hint">
        Custom fields: {kind === "company" ? "company.field" : "company.field, person.field or employment.field"}.
      </p>
    </section>
  )
}
