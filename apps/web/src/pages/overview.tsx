import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { Building2, MoreHorizontal, RefreshCw, Table2, TriangleAlert, Upload, Users } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useAuth } from "@/lib/auth-context"
import { recordAPI } from "@/lib/records"
import { parseRecordOverview, relativeTime } from "@/lib/record-overview"
import {
  ErrorState,
  List,
  ListRow,
  PageContent,
  PageHeader,
  SectionHeading,
  Stats,
  StatusBadge
} from "@/design-system/patterns/workbench"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { GetStartedCard } from "@/features/onboarding/get-started-card"
import { GlobalDemoAction, useGlobalDemo } from "@/features/onboarding/global-demo-action"
import "./overview.css"

const number = new Intl.NumberFormat()
const count = (value: number, one: string, many: string) => `${number.format(value)} ${value === 1 ? one : many}`

/** Finished and idle workbooks need no label; only work in progress and problems do. */
function WorkbookStatus({ status }: { status: string }) {
  if (status === "running") return <StatusBadge tone="accent">Running</StatusBadge>
  if (status === "failed") return <StatusBadge tone="danger">Failed</StatusBadge>
  if (status === "completed_with_errors") return <StatusBadge tone="danger">Has errors</StatusBadge>
  return null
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
      parseRecordOverview(await recordAPI<unknown>("records/summary", undefined, "GET", signal)),
    staleTime: 15000,
    refetchInterval: 30000
  })
  const data = query.data
  const gaps = data ? data.people - data.people_with_email : 0
  const attention = data
    ? [
        data.failed_workbooks > 0 && {
          to: "/workbooks?status=failed",
          icon: <TriangleAlert />,
          title: count(data.failed_workbooks, "failed workbook", "failed workbooks")
        },
        gaps > 0 && {
          to: "/people?filter=needs_email",
          icon: <Users />,
          title: `${count(gaps, "person", "people")} without email`
        },
        data.companies_needing_domain > 0 && {
          to: "/companies?filter=needs_domain",
          icon: <Building2 />,
          title: `${count(data.companies_needing_domain, "company", "companies")} without domain`
        }
      ].filter((item) => item !== false)
    : []

  return (
    <div className="workbench-page">
      <PageHeader
        title="Overview"
        actions={
          <>
            <Popover>
              <PopoverTrigger
                render={<Button variant="ghost" size="icon" aria-label="Overview options" title="Overview options" />}
              >
                <MoreHorizontal aria-hidden="true" />
              </PopoverTrigger>
              <PopoverContent align="end" className="w-64">
                <PopoverTitle className="sr-only">Overview options</PopoverTitle>
                <Button variant="ghost" onClick={() => void query.refetch()} disabled={query.isFetching}>
                  <RefreshCw className={query.isFetching ? "animate-spin" : ""} />
                  Refresh
                </Button>
                <GlobalDemoAction demo={demo} />
              </PopoverContent>
            </Popover>
            {canWrite && (
              <Link
                to="/companies?import=1"
                className={buttonVariants({ variant: "outline" })}
                aria-label="Import records"
              >
                <Upload aria-hidden="true" />
                Import
              </Link>
            )}
          </>
        }
      />
      <PageContent className="overview-content">
        {canWrite && (
          <GetStartedCard key={activeWorkspaceId} overview={query.isError ? undefined : data} demo={demo} />
        )}
        {access.isError && (
          <div className="overview-notice" role="alert">
            Could not check editing access.{" "}
            <button onClick={() => void access.refetch()}>Try again</button>
          </div>
        )}
        {!data && query.isError ? (
          <ErrorState
            title="Could not load the overview"
            error={query.error}
            retry={() => void query.refetch()}
          />
        ) : !data ? (
          <div className="overview-data" aria-label="Loading workspace overview" role="status">
            <Skeleton className="h-14 rounded-lg" />
            <Skeleton className="h-48 rounded-lg" />
            <span className="sr-only">Loading your workspace…</span>
          </div>
        ) : (
          <div className="overview-data">
            {query.isError && (
              <div className="overview-notice" role="alert">
                Showing the last saved numbers.{" "}
                <button onClick={() => void query.refetch()}>Try again</button>
              </div>
            )}
            <Stats
              items={[
                { label: "Companies", value: number.format(data.companies), to: "/companies" },
                { label: "People", value: number.format(data.people), to: "/people" },
                {
                  label: "Verified emails",
                  value: number.format(data.verified_emails),
                  note: data.people > 0 ? `${Math.round((data.verified_emails / data.people) * 100)}%` : undefined,
                  to: "/analytics"
                },
                {
                  label: "Running",
                  value: number.format(data.running_workbooks),
                  to: "/workbooks?status=running"
                }
              ]}
            />
            {attention.length > 0 && (
              <section>
                <SectionHeading title="Needs attention" />
                <List>
                  {attention.map((item) => (
                    <ListRow key={item.to} {...item} />
                  ))}
                </List>
              </section>
            )}
            <section>
              <SectionHeading
                title="Workbooks"
                action={
                  data.workbooks.length > 0 && (
                    <Link to="/workbooks" className="workbench-text-action">
                      View all
                    </Link>
                  )
                }
              />
              {data.workbooks.length ? (
                <List>
                  {data.workbooks.map((workbook) => (
                    <ListRow
                      key={workbook.id}
                      to={`/workbooks/${workbook.id}`}
                      icon={<Table2 />}
                      title={workbook.name}
                      meta={
                        <>
                          <WorkbookStatus status={workbook.status} />
                          <span title={relativeTime(workbook.updated_at)}>
                            {count(workbook.total_rows, "record", "records")}
                          </span>
                        </>
                      }
                    />
                  ))}
                </List>
              ) : (
                <p className="overview-empty">
                  No workbooks yet.{" "}
                  <Link to={data.people && !data.companies ? "/people" : "/companies"}>
                    {data.people && !data.companies ? "View people" : "View companies"}
                  </Link>
                </p>
              )}
            </section>
            {data.imports.length > 0 && (
              <section>
                <SectionHeading title="Recent imports" />
                <List>
                  {data.imports.map((batch, index) => (
                    <ListRow
                      key={`${batch.source}:${batch.created_at}:${index}`}
                      icon={<Upload />}
                      title={batch.source.replace(/^import:/, "")}
                      meta={
                        <>
                          <span>
                            {number.format(batch.imported)} accepted
                            {batch.rejected ? ` · ${number.format(batch.rejected)} rejected` : ""}
                          </span>
                          <time dateTime={batch.created_at}>{relativeTime(batch.created_at)}</time>
                        </>
                      }
                    />
                  ))}
                </List>
              </section>
            )}
          </div>
        )}
      </PageContent>
    </div>
  )
}
