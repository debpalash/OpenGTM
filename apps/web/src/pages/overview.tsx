import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import {
  ArrowRight,
  ArrowUpRight,
  Building2,
  Check,
  ChevronDown,
  Clock3,
  MailCheck,
  RefreshCw,
  Table2,
  Upload,
  Users
} from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useAuth } from "@/lib/auth-context"
import { recordAPI } from "@/lib/records"
import { parseRecordOverview, relativeTime } from "@/lib/record-overview"
import {
  ErrorState,
  PageHeader,
  SectionHeading,
  StatusBadge
} from "@/design-system/patterns/workbench"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { GetStartedCard } from "@/features/onboarding/get-started-card"
import { GlobalDemoAction, useGlobalDemo } from "@/features/onboarding/global-demo-action"
import "./overview.css"

const number = new Intl.NumberFormat()
function executionTone(status: string) {
  return status === "failed" || status === "completed_with_errors"
    ? ("danger" as const)
    : status === "running"
      ? ("accent" as const)
      : status === "complete"
        ? ("positive" as const)
        : ("neutral" as const)
}
export default function OverviewPage() {
  const { activeWorkspaceId } = useAuth()
  const demo = useGlobalDemo()
  // The import and sample routes both require tables.write in this workspace.
  const access = useQuery({
    queryKey: ["record-access", activeWorkspaceId],
    queryFn: ({ signal }) => recordAPI<{ can_write: boolean }>("records/access", undefined, "GET", signal),
    staleTime: 30000
  })
  const canWrite = access.data?.can_write === true
  const query = useQuery({
    queryKey: ["record-overview", activeWorkspaceId],
    queryFn: async ({ signal }) =>
      parseRecordOverview(
        await recordAPI<unknown>("records/summary", undefined, "GET", signal)
      ),
    staleTime: 15000,
    refetchInterval: 30000
  })
  const data = query.data
  const gaps = data ? data.people - data.people_with_email : 0
  const coverage =
    data && data.people > 0
      ? Math.round((data.verified_emails / data.people) * 100)
      : null
  return (
    <div className="workbench-page overview-page">
      <PageHeader
        title="Overview"
        actions={
          <>
            {canWrite && <Link
              to="/companies?import=1"
              className={buttonVariants({ variant: "outline" })}
              aria-label="Import records"
            >
              <Upload aria-hidden="true" />
              Import
            </Link>}
            <Popover>
              <PopoverTrigger render={<Button variant="ghost" aria-label="Demo and Overview options" />}>
                Demo <ChevronDown aria-hidden="true" />
              </PopoverTrigger>
              <PopoverContent align="end" className="w-64">
                <PopoverTitle className="sr-only">Overview options</PopoverTitle>
                <Button variant="ghost" onClick={() => void query.refetch()} disabled={query.isFetching}>
                  <RefreshCw className={query.isFetching ? "animate-spin" : ""} />
                  Refresh
                </Button>
                {data && <span className="text-xs text-center text-muted-foreground">Updated {relativeTime(data.sampled_at).toLowerCase()}</span>}
                <GlobalDemoAction demo={demo} />
              </PopoverContent>
            </Popover>
          </>
        }
      />
      {canWrite && <GetStartedCard key={activeWorkspaceId} overview={query.isError ? undefined : data} demo={demo} />}
      {access.isError && (
        <div className="overview-notice" role="alert">
          Could not check editing access.{" "}
          <button onClick={() => void access.refetch()}>Try again</button>
        </div>
      )}
      {!data && query.isError ? (
        <ErrorState
          title="Your overview is temporarily unavailable"
          error={query.error}
          retry={() => void query.refetch()}
        />
      ) : !data ? (
        <div
          className="overview-content"
          aria-label="Loading workspace overview"
          role="status"
        >
          <div className="overview-metrics">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton className="h-32 rounded-xl" key={i} />
            ))}
          </div>
          <Skeleton className="h-80 rounded-xl" />
          <span className="sr-only">Loading your workspace…</span>
        </div>
      ) : (
        <div className="overview-content">
          {query.isError && (
            <div className="overview-notice" role="alert">
              The latest update failed. Showing the last successful summary.{" "}
              <button onClick={() => void query.refetch()}>Try again</button>
            </div>
          )}
          <div className="overview-metrics">
            {[
              {
                label: "Companies",
                value: data.companies,
                icon: Building2,
                to: "/companies"
              },
              {
                label: "People",
                value: data.people,
                icon: Users,
                to: "/people"
              },
              {
                label: "Verified emails",
                value: data.verified_emails,
                icon: MailCheck,
                sub:
                  coverage === null
                    ? undefined
                    : `${coverage}%`,
                to: "/analytics"
              },
              {
                label: "Running",
                value: data.running_workbooks,
                icon: Table2,
                to: "/workbooks?status=running"
              }
            ].map((metric) => (
              <Link
                to={metric.to}
                className="overview-metric"
                key={metric.label}
              >
                <div className="overview-metric-label">
                  <span>{metric.label}</span>
                  <metric.icon aria-hidden="true" />
                </div>
                <div className="overview-metric-value">
                  <strong>{number.format(metric.value)}</strong>
                  {metric.sub && <span>{metric.sub}</span>}
                </div>
              </Link>
            ))}
          </div>
          <div className="overview-columns">
            <div className="overview-main">
              <section className="workbench-panel overview-workbooks">
                <SectionHeading
                  title="Workbooks"
                  action={
                    <Link to="/workbooks" className="workbench-text-action">
                      View all
                      <ArrowUpRight />
                    </Link>
                  }
                />
                {data.workbooks.length ? (
                  <div className="overview-workbook-list">
                    {data.workbooks.map((workbook) => (
                      <Link
                        to={`/workbooks/${workbook.id}`}
                        className="overview-workbook"
                        key={workbook.id}
                      >
                        <span className="overview-workbook-icon">
                          <Table2 aria-hidden="true" />
                        </span>
                        <div>
                          <strong>{workbook.name}</strong>
                          <span title={relativeTime(workbook.updated_at)}>{number.format(workbook.total_rows)} records</span>
                        </div>
                        <StatusBadge tone={executionTone(workbook.status)} dot>
                          {workbook.status === "complete"
                            ? "Complete"
                            : workbook.status === "completed_with_errors"
                            ? "Complete with errors"
                            : workbook.status.charAt(0).toUpperCase() +
                              workbook.status.slice(1)}
                        </StatusBadge>
                        <ArrowUpRight aria-hidden="true" />
                      </Link>
                    ))}
                  </div>
                ) : (
                  <div className="overview-workbook-empty">
                    <Table2 aria-hidden="true" />
                    <h3>No workbooks yet</h3>
                    <Link to={data.people && !data.companies ? "/people" : "/companies"} className="workbench-text-action">
                      {data.people && !data.companies ? "View people" : "View companies"}
                      <ArrowRight />
                    </Link>
                  </div>
                )}
              </section>
            </div>
            <aside className="overview-sidebar">
              {(data.failed_workbooks > 0 || gaps > 0 || data.companies_needing_domain > 0) && (
                <section className="workbench-panel overview-attention">
                <SectionHeading title="Needs attention" />
                {data.failed_workbooks > 0 && (
                  <Link
                    to="/workbooks?status=failed"
                    className="overview-attention-item"
                    data-tone="warning"
                  >
                    <Clock3 aria-hidden="true" />
                    <span>
                      <strong>
                        {number.format(data.failed_workbooks)} failed{" "}
                        {data.failed_workbooks === 1 ? "workbook" : "workbooks"}
                      </strong>
                    </span>
                    <ArrowUpRight aria-hidden="true" />
                  </Link>
                )}
                {gaps > 0 && (
                  <Link
                    to="/people?filter=needs_email"
                    className="overview-attention-item"
                  >
                    <Users aria-hidden="true" />
                    <span>
                      <strong>
                        {number.format(gaps)} {gaps === 1 ? "person" : "people"}{" "}
                        without email
                      </strong>
                    </span>
                    <ArrowUpRight aria-hidden="true" />
                  </Link>
                )}
                {data.companies_needing_domain > 0 && (
                  <Link
                    to="/companies?filter=needs_domain"
                    className="overview-attention-item"
                  >
                    <Building2 aria-hidden="true" />
                    <span>
                      <strong>
                        {number.format(data.companies_needing_domain)}{" "}
                        {data.companies_needing_domain === 1
                          ? "company"
                          : "companies"}{" "}
                        without domain
                      </strong>
                    </span>
                    <ArrowUpRight aria-hidden="true" />
                  </Link>
                )}
                </section>
              )}
              {data.imports.length > 0 && (
                <details className="workbench-panel overview-shortcuts overview-imports">
                  <summary><h2>Imports</h2><ChevronDown aria-hidden="true" /></summary>
                  <div className="overview-import-list">
                    {data.imports.map((batch, index) => (
                      <div
                        className="overview-import"
                        key={`${batch.source}:${batch.created_at}:${index}`}
                      >
                        <span className="overview-import-icon">
                          <Check aria-hidden="true" />
                        </span>
                        <div>
                          <strong>
                            {batch.source.replace(/^import:/, "")}
                          </strong>
                          <span>
                            {number.format(batch.imported)} accepted
                            {batch.rejected
                              ? ` · ${number.format(batch.rejected)} rejected`
                              : ""}
                          </span>
                        </div>
                        <time dateTime={batch.created_at}>
                          {relativeTime(batch.created_at)}
                        </time>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </aside>
          </div>
        </div>
      )}
    </div>
  )
}
