import { DestinationSetup } from "@/features/activation/destination-setup"
import { currentDestinationType } from "@/features/activation/destination-catalog"
import { AudienceControls } from "@/features/activation/audience-controls"
import { DestinationWorkbench } from "@/features/activation/destination-workbench"
import { useActivationAccess } from "@/features/activation/use-activation-access"
import { AudienceMemberItem } from "@/features/activation/audience-member"
import { Link, useSearchParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { getActiveWorkspace } from "@/lib/auth"
import { recordAPI } from "@/lib/records"
import { relativeTime } from "@/lib/record-overview"
import {
  audienceSubject,
  audienceScope
} from "@/features/activation/audience-subject"
import {
  PageHeader,
  ErrorState,
  ViewState,
  StatusBadge
} from "@/design-system/patterns/workbench"
import "./audiences.css"
import { useState } from "react"
import {
  ArrowDownLeft,
  ArrowUpRight,
  Building2
} from "lucide-react"

import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import {
  useAudienceDestinations,
  useAudienceEvents,
  useAudienceMembers,
  useAudiences,
  useDestinationTypes
} from "@/lib/hooks"

const ago = (value: string | null) => (value ? relativeTime(value) : "Never")

interface AudienceAccount {
  key: string
  company: string
  website: string
  contacts: number
  with_email: number
  with_phone: number
  decision_makers: number
  avg_score: number
  email_coverage_pct: number
  phone_coverage_pct: number
  signal_count: number
  signal_weight: number
  profiles: { lead_id: number; name: string; title: string; email: string }[]
}

export default function AudiencesPage() {
  const audiences = useAudiences()
  const [params, setParams] = useSearchParams()
  const selectedId = params.get("audience") ?? audiences.data?.[0]?.id ?? null
  const setSelectedId = (id: string) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous)
      next.set("audience", id)
      next.delete("members_offset")
      return next
    })
  const rawOffset = Number(params.get("members_offset"))
  const offset =
    Number.isSafeInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0
  const setOffset = (value: number) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous)
        if (value) next.set("members_offset", String(value))
        else next.delete("members_offset")
        return next
      },
      { replace: true }
    )
  const selected = audiences.data?.find(
    (audience) => audience.id === selectedId
  )
  // A saved link can point at a deleted audience. Only poll a resolved selection.
  const resolvedId = selected?.id ?? null
  const members = useAudienceMembers(resolvedId, offset)
  const events = useAudienceEvents(resolvedId)
  const destinations = useAudienceDestinations(resolvedId)
  const destinationTypes = useDestinationTypes()
  const activationAccess = useActivationAccess()
  const canActivate =
    activationAccess.data?.can_write === true && !activationAccess.isError
  const accountQuery = useQuery({
    queryKey: [
      "audience-accounts",
      getActiveWorkspace(),
      selectedId,
      selected?.refreshed_at
    ],
    queryFn: ({ signal }) =>
      recordAPI<{
        accounts: AudienceAccount[]
        summary: {
          account_count: number
          contact_count: number
          accounts_with_signals: number
          accounts_with_decision_makers: number
        }
        pagination: {
          limit: number
          offset: number
          next_offset: number | null
          total: number
        }
      }>(`audiences/${selectedId}/accounts`, undefined, "GET", signal),
    enabled: !!selected && audienceScope(selected.filters) === "Legacy leads"
  })
  const accountRollup = accountQuery.data
  const [refreshReceipt, setRefreshReceipt] = useState<{
    id: string
    entered: number
    exited: number
    changed: number
    unchanged: number
    refreshed_at: string | null
  } | null>(null)

  return (
    <div className="workbench-page audiences-page">
      <PageHeader
        title="Audiences"
        actions={!!audiences.data?.length &&
          <Button
            variant="outline"
            render={<Link to="/people" />}
            nativeButton={false}
          >
            Create from people
          </Button>
        }
      />
      <div className={audiences.data?.length ? "audiences-layout" : undefined}>
        {!!audiences.data?.length && <aside className="audiences-list" aria-label="Saved audiences">
          <label className="sr-only" htmlFor="audience-picker">
            Saved audiences
          </label>
          <select
            id="audience-picker"
            className="audiences-picker"
            value={resolvedId ?? ""}
            onChange={(event) => setSelectedId(event.target.value)}
          >
            <option value="" disabled>
              Choose an audience
            </option>
            {audiences.data?.map((audience) => (
              <option value={audience.id} key={audience.id}>
                {audience.name}
              </option>
            ))}
          </select>
          {audiences.isError && audiences.data && (
            <ErrorState
              error={audiences.error}
              retry={() => void audiences.refetch()}
            />
          )}
          {audiences.data?.map((audience) => (
            <button
              key={audience.id}
              onClick={() => setSelectedId(audience.id)}
              aria-current={selectedId === audience.id ? "true" : undefined}
              className={`audiences-list-item w-full rounded-lg text-left transition-colors ${selectedId === audience.id ? "bg-accent text-accent-foreground" : "hover:bg-muted/50"}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium">
                  {audience.name}
                </span>
                <Badge variant="secondary">
                  {audience.refreshed_at ? audience.member_count : <span aria-label="Not refreshed">—</span>}
                </Badge>
              </div>
            </button>
          ))}
        </aside>}

        <section aria-label="Audience details" className="audiences-detail">
          {audiences.isError && !audiences.data?.length ? (
            <ErrorState error={audiences.error} retry={() => void audiences.refetch()} />
          ) : !selected ? (
            <ViewState
              title={
                audiences.isPending
                  ? "Loading audiences…"
                  : selectedId ? "Audience unavailable" : "No audiences yet"
              }
              kind={audiences.isPending ? "loading" : selectedId ? "error" : "empty"}
              description={selectedId && !audiences.isPending ? "Choose another audience or retry." : undefined}
              action={audiences.isPending ? undefined : selectedId ? (
                <Button variant="outline" onClick={() => void audiences.refetch()}>Retry</Button>
              ) : (
                <div className="flex flex-wrap justify-center gap-2">
                  <Button render={<Link to="/companies" />} nativeButton={false} aria-label="Create from companies">
                    From companies
                  </Button>
                  <Button variant="outline" render={<Link to="/people" />} nativeButton={false} aria-label="Create from people">
                    From people
                  </Button>
                </div>
              )}
            />
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-semibold">{selected.name}</h2>
                    <StatusBadge
                      tone={
                        selected.refresh_health === "healthy"
                          ? "positive"
                          : selected.refresh_health === "degraded"
                            ? "warning"
                            : "neutral"
                      }
                    >
                      {selected.refresh_health === "healthy"
                        ? "Healthy"
                        : selected.refresh_health === "degraded"
                          ? "Needs review"
                          : "Not refreshed"}
                    </StatusBadge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {audienceScope(selected.filters)}
                    {selected.refreshed_at && ` · Updated ${ago(selected.refreshed_at)}`}
                  </p>
                  {selected.last_refresh_error && (
                    <p
                      className="mt-1 text-xs text-destructive"
                      title={selected.last_refresh_error}
                    >
                      Refresh failed {selected.consecutive_refresh_failures}×:{" "}
                      {selected.last_refresh_error}
                    </p>
                  )}
                </div>
                <AudienceControls
                  key={selected.id}
                  audience={selected}
                  onRefreshed={(result) =>
                    setRefreshReceipt({
                      id: result.audience.id,
                      entered: result.entered,
                      exited: result.exited,
                      changed: result.changed,
                      unchanged: result.unchanged,
                      refreshed_at: result.audience.refreshed_at
                    })
                  }
                />
              </div>

              {refreshReceipt?.id === selected.id && (
                <div role="status" className="audiences-receipt">
                  <strong>Refreshed {relativeTime(refreshReceipt.refreshed_at)}</strong>
                  <span>
                    {refreshReceipt.entered} entered · {refreshReceipt.exited}{" "}
                    exited · {refreshReceipt.changed} changed ·{" "}
                    {refreshReceipt.unchanged} unchanged
                  </span>
                </div>
              )}
              {accountQuery.isError && (
                <ErrorState
                  error={accountQuery.error}
                  retry={() => void accountQuery.refetch()}
                />
              )}
              <Tabs key={selected.id} defaultValue="members">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <TabsList variant="line" aria-label="Audience views" className="min-w-0 flex-[1_1_19rem]">
                    <TabsTrigger value="members">Members {selected.refreshed_at && selected.member_count}</TabsTrigger>
                    <TabsTrigger value="destinations">Destinations
                      {(destinations.isError || destinations.data?.some(item => item.last_error)) && (
                        <span className="text-destructive" aria-label="Needs review">!</span>
                      )}
                    </TabsTrigger>
                    <TabsTrigger value="activity">Activity</TabsTrigger>
                    {accountRollup && <TabsTrigger value="accounts">Accounts</TabsTrigger>}
                  </TabsList>
                  <DestinationSetup
                    key={selected.id}
                    audience={selected}
                    catalog={destinationTypes}
                  />
                </div>
                {accountRollup && (
                  <TabsContent value="accounts">
                    <Card>
                      <CardHeader>
                        <div className="flex items-center justify-between">
                          <CardTitle className="flex items-center gap-2 text-sm">
                            <Building2 className="size-4" /> Account rollup
                          </CardTitle>
                          <div className="flex flex-wrap gap-2">
                            <Badge variant="outline">
                              {accountRollup.summary.account_count} accounts
                            </Badge>
                            <Badge variant="outline">
                              {accountRollup.summary.accounts_with_signals}{" "}
                              signaling
                            </Badge>
                            <Badge variant="outline">
                              {
                                accountRollup.summary
                                  .accounts_with_decision_makers
                              }{" "}
                              with decision makers
                            </Badge>
                          </div>
                        </div>
                      </CardHeader>
                      <CardContent className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                        {accountRollup.accounts.slice(0, 12).map((account) => (
                          <div
                            key={account.key}
                            className="rounded-md border p-3"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium">
                                  {account.company}
                                </p>
                                <p className="truncate text-xs text-muted-foreground">
                                  {account.key}
                                </p>
                              </div>
                              <Badge
                                variant={
                                  account.signal_weight > 0
                                    ? "default"
                                    : "secondary"
                                }
                              >
                                {account.signal_weight} intent
                              </Badge>
                            </div>
                            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                              <div>
                                <p className="font-semibold">
                                  {account.contacts}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  contacts
                                </p>
                              </div>
                              <div>
                                <p className="font-semibold">
                                  {account.decision_makers}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  decision makers
                                </p>
                              </div>
                              <div>
                                <p className="font-semibold">
                                  {account.avg_score}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  avg score
                                </p>
                              </div>
                            </div>
                            <div className="mt-3 flex gap-3 text-xs text-muted-foreground">
                              <span>{account.email_coverage_pct}% email</span>
                              <span>{account.phone_coverage_pct}% phone</span>
                              <span>{account.signal_count} signals</span>
                            </div>
                            <div className="mt-2 flex -space-x-1">
                              {account.profiles.slice(0, 4).map((profile) => (
                                <a
                                  key={profile.lead_id}
                                  href={`/leads/${profile.lead_id}`}
                                  title={`${profile.name}${profile.title ? ` · ${profile.title}` : ""}`}
                                  className="grid size-7 place-items-center rounded-full border bg-background text-xs font-medium hover:z-10 hover:border-primary"
                                >
                                  {profile.name
                                    .split(/\s+/)
                                    .map((part) => part[0])
                                    .join("")
                                    .slice(0, 2)
                                    .toUpperCase()}
                                </a>
                              ))}
                            </div>
                          </div>
                        ))}
                        {!accountRollup.accounts.length && (
                          <p className="py-3 text-xs text-muted-foreground">
                            No accounts in this audience yet.
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  </TabsContent>
                )}
                <TabsContent value="members" className="divide-y divide-border">
                  {members.isLoading && <Skeleton className="h-28 w-full" />}
                  {members.isError && (
                    <ErrorState
                      error={members.error}
                      retry={() => void members.refetch()}
                    />
                  )}
                  {members.data?.map((member) => (
                    <AudienceMemberItem member={member} key={member.id} />
                  ))}
                  {!members.isLoading && !members.data?.length && (!members.isError || offset > 0) && (
                      <div className="space-y-2 py-8 text-center text-xs text-muted-foreground">
                        {!members.isError && <p>No records on this page. Refresh membership.</p>}
                        {offset > 0 && (
                          <Button size="sm" variant="outline" onClick={() => setOffset(0)}>
                            First page
                          </Button>
                        )}
                      </div>
                    )}
                  {!!selected.member_count && !!members.data?.length && (
                    <div className="audiences-pagination">
                      <span role="status">
                        {offset + 1}–{offset + members.data.length}
                        {offset + members.data.length <= selected.member_count && ` of ${selected.member_count}`}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!offset || members.isFetching}
                        onClick={() => setOffset(Math.max(0, offset - 100))}
                      >
                        Previous
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={
                          offset + 100 >= selected.member_count ||
                          members.isFetching ||
                          !members.data?.length
                        }
                        onClick={() => setOffset(offset + 100)}
                      >
                        Next
                      </Button>
                    </div>
                  )}
                </TabsContent>
                <TabsContent value="activity" className="divide-y divide-border">
                  {events.isLoading && <Skeleton className="h-28 w-full" />}
                  {events.isError && (
                    <ErrorState
                      error={events.error}
                      retry={() => void events.refetch()}
                    />
                  )}
                  {events.data?.map((event) => (
                    <div
                      key={event.id}
                      className="flex gap-2 p-3 text-sm"
                    >
                      {event.event_type === "entered" ? (
                        <ArrowDownLeft className="size-4 shrink-0 text-[var(--gtm-success)]" />
                      ) : (
                        <ArrowUpRight className="size-4 shrink-0 text-[var(--gtm-warning)]" />
                      )}
                      <div className="min-w-0">
                        <p className="truncate font-medium">
                          {audienceSubject(event).name}
                        </p>
                        <p className="text-muted-foreground">
                          {event.event_type} · {ago(event.created_at)}
                        </p>
                      </div>
                    </div>
                  ))}
                  {!events.isLoading &&
                    !events.isError &&
                    !events.data?.length && (
                      <p className="py-8 text-center text-xs text-muted-foreground">
                        No changes yet.
                      </p>
                    )}
                </TabsContent>
                <TabsContent value="destinations" className="space-y-3">
                  {destinations.isLoading && <Skeleton className="h-28 w-full" />}
                  {destinations.isError && (
                    <ErrorState
                      error={destinations.error}
                      retry={() => void destinations.refetch()}
                    />
                  )}
                  {destinationTypes.isError && (
                    <div role="alert" className="destination-error">
                      <p>Integration status could not be checked.</p>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void destinationTypes.refetch()}
                      >
                        Try integration status again
                      </Button>
                    </div>
                  )}
                  {activationAccess.isPending && (
                    <p role="status" className="text-xs text-muted-foreground">
                      Checking activation permissions…
                    </p>
                  )}
                  {activationAccess.isError && (
                    <div role="alert" className="text-xs text-destructive">
                      Activation permissions could not be checked.{" "}
                      <button
                        type="button"
                        className="underline"
                        onClick={() => void activationAccess.refetch()}
                      >
                        Try permissions again
                      </button>
                    </div>
                  )}
                  {!activationAccess.isPending &&
                    !activationAccess.isError &&
                    !canActivate && (
                      <p
                        role="status"
                        className="text-xs text-muted-foreground"
                      >
                        View only. Activation access is required to sync.
                      </p>
                    )}
                  {destinations.data?.map((destination) => (
                    <DestinationWorkbench
                      key={destination.id}
                      destination={destination}
                      audience={selected}
                      maturity={
                        destinationTypes.isFetching
                          ? "Checking status"
                          : currentDestinationType(
                              destinationTypes.isSuccess ? destinationTypes.data : undefined,
                              destination.destination_type
                            )?.maturity ?? "Status unavailable"
                      }
                    />
                  ))}
                  {!destinations.isLoading &&
                    !destinations.isError &&
                    !destinations.data?.length && (
                      <p className="py-3 text-center text-xs text-muted-foreground">
                        No destinations yet.
                      </p>
                    )}
                </TabsContent>
              </Tabs>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
