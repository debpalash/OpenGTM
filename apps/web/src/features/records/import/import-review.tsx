import { CheckCircle2, Download, FileSpreadsheet } from "lucide-react"
import { Button } from "@/design-system/primitives"
import { downloadData, type ImportResult, type RecordKind } from "@/lib/records"
import { migrationReview, type ImportMatches, type ImportPlan } from "./preflight"

export function ImportReview({
  result,
  plan,
  matches,
  complete,
  filename,
  source,
  kind,
  onOpenRecord,
  onSelectImported
}: {
  result: ImportResult
  plan: ImportPlan | null
  matches: ImportMatches
  complete: boolean
  filename: string
  source: string
  kind: RecordKind
  onOpenRecord: (id: string) => void
  onSelectImported: (ids: string[]) => void
}) {
  const rejected = result.rows.filter((row) => row.status === "rejected")
  const accepted = complete ? result.rows.filter((row) => row.status === "accepted") : []
  return (
    <section aria-label={complete ? "Import results" : "Import review"}>
      <div className="record-import-result-title">
        {complete ? (
          <CheckCircle2 aria-hidden="true" />
        ) : (
          <FileSpreadsheet aria-hidden="true" />
        )}
        <div>
          <h2>
            {complete
              ? result.replayed
                ? "Completed batch recovered"
                : "Import complete"
              : "Review your import"}
          </h2>
          <p>
            {filename} · {source}
          </p>
        </div>
      </div>
      <dl className="record-import-totals">
        <div>
          <dt>{complete ? "Accepted rows" : "Ready to import"}</dt>
          <dd>{result.imported.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Rejected rows</dt>
          <dd>{result.rejected.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Total rows</dt>
          <dd>{result.total.toLocaleString()}</dd>
        </div>
      </dl>
      <p className="record-import-hint">
        {!complete && "Accepted rows create or update records. Rejected rows are skipped. Manually reviewed facts keep their owners. "}
        Importing won’t start enrichment.
      </p>
      {matches.shared.length > 0 && (
        <div className="record-import-warning">
          <strong>{result.imported.toLocaleString()} accepted rows point to {matches.distinct.toLocaleString()} distinct {matches.distinct === 1 ? "record" : "records"}.</strong>
          <p>Rows {matches.shared[0].slice(0, 5).join(", ")}{matches.shared[0].length > 5 ? "…" : ""} share a record.
            {!complete && " Check the IDs or go back to adjust the mapping."}</p>
        </div>
      )}
      {plan && (
        <>
          <p className="record-import-hint">
            {plan.fields.length} {plan.fields.length === 1 ? "column" : "columns"} · {plan.custom} custom · {plan.ignored} skipped
          </p>
          {plan.skippedValues > 0 && (
            <p className="record-import-warning">
              Skipped columns contain {plan.skippedValues.toLocaleString()} nonempty {plan.skippedValues === 1 ? "cell" : "cells"}:{" "}
              {plan.fields.filter(({ target, stats }) => !target && stats.filled)
                .map(({ column }) => column.name).join(", ")}.
              {!complete && " Go back to keep them as custom fields."}
            </p>
          )}
          {plan.markers > 0 && (
            <p className="record-import-warning">
              Mapped columns contain {plan.markers.toLocaleString()} possible export {plan.markers === 1 ? "error" : "errors"}.
              {!complete && " Re-export missing values before importing."}
            </p>
          )}
        </>
      )}
      {result.warnings.map((warning) => (
        <p key={warning} className="record-import-warning">
          {warning}
        </p>
      ))}
      {rejected.length > 0 && (
        <>
          <h3 className="import-rejection-title">Rows needing attention</h3>
          <div
            className="record-import-errors"
            role="region"
            aria-label="Rejected rows"
            tabIndex={0}
          >
            {rejected.slice(0, 50).map((row) => (
              <p key={row.row}>
                <strong>Row {row.row}</strong> · {row.error}
              </p>
            ))}
          </div>
          {rejected.length > 50 && (
            <p className="record-import-hint">
              50 of {rejected.length.toLocaleString()} rejected rows shown.
              Download the full report below.
            </p>
          )}
        </>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={() =>
          downloadData(JSON.stringify(result, null, 2), "import-report.json")
        }
      >
        <Download aria-hidden="true" />
        Download row report
      </Button>
      {plan && (
        <>
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              downloadData(
                JSON.stringify(migrationReview(kind, plan, result, matches), null, 2),
                `migration-${result.preview ? "preview" : "receipt"}.json`
              )
            }
          >
            <Download aria-hidden="true" />
            Download migration review
          </Button>
          <p className="record-import-hint">
            Migration review includes headers, mappings, counts and row numbers, not cell values or record IDs.
          </p>
        </>
      )}
      {complete && matches.distinct > 0 && (
        <section
          className="import-connected-records"
          aria-label="Imported records"
        >
          <h3>
            {matches.distinct.toLocaleString()} connected{" "}
            {kind === "company"
              ? matches.distinct === 1
                ? "company"
                : "companies"
              : matches.distinct === 1
                ? "person"
                : "people"}
          </h3>
          <div>
            {accepted.slice(0, 5).map((row) => (
              <Button
                key={row.row}
                size="sm"
                variant="outline"
                onClick={() => onOpenRecord(row.id!)}
              >
                View row {row.row} record
              </Button>
            ))}
          </div>
          <Button variant="outline" onClick={() => onSelectImported([...new Set(accepted.map((row) => row.id!))])}>
            Select records for enrichment
          </Button>
          <p>
            Review providers and cost before running enrichment.
          </p>
        </section>
      )}
    </section>
  )
}
