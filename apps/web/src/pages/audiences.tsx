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
  PageContent,
  ErrorState,
  List,
  ListRow,
  Stats,
  ViewState,
  StatusBadge
} from "@/design-system/patterns/workbench"
import "./audiences.css"
import { useState } from "react"
import { ArrowDownLeft, ArrowUpRight } from "lucide-react"

import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { Button, buttonVariants } from "@/components/ui/button"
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
          <Link
            to="/people"
            className={buttonVariants({ variant: "outline" })}
            aria-label="New audience from people"
          >
            New audience
          </Link>
        }
      />
      <PageContent width="wide" className={audiences.data?.length ? "audiences-layout" : undefined}>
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
              className="audiences-list-item"
            >
              <span className="audiences-list-name">{audience.name}</span>
              <span className="audiences-list-count">
                {audience.refreshed_at ? audience.member_count : <span aria-label="Not refreshed">—</span>}
              </span>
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
            <div className="audiences-selected">
              <div className="audiences-head">
                <div className="audiences-title">
                  <div className="audiences-title-row">
                    <h2>{selected.name}</h2>
                    {selected.refresh_health !== "healthy" && (
                      <StatusBadge tone={selected.refresh_health === "degraded" ? "warning" : "neutral"}>
                        {selected.refresh_health === "degraded" ? "Needs review" : "Not refreshed"}
                      </StatusBadge>
                    )}
                  </div>
                  <p className="audiences-sub">
                    {audienceScope(selected.filters)}
                    {selected.refreshed_at && ` · Updated ${ago(selected.refreshed_at)}`}
                  </p>
                  {selected.last_refresh_error && (
                    <p className="audiences-fail" title={selected.last_refresh_error}>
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
                <p role="status" className="audiences-receipt">
                  <strong>Refreshed {relativeTime(refreshReceipt.refreshed_at)}</strong>
                  {" · "}
                  {refreshReceipt.entered} entered · {refreshReceipt.exited}{" "}
                  exited · {refreshReceipt.changed} changed ·{" "}
                  {refreshReceipt.unchanged} unchanged
                </p>
              )}
              {accountQuery.isError && (
                <ErrorState
                  error={accountQuery.error}
                  retry={() => void accountQuery.refetch()}
                />
              )}
              <Tabs key={selected.id} defaultValue="members">
                <TabsList variant="line" aria-label="Audience views" className="audiences-tabs">
                  <TabsTrigger value="members">Members {selected.refreshed_at && selected.member_count}</TabsTrigger>
                  <TabsTrigger value="destinations">Destinations
                    {(destinations.isError || destinations.data?.some(item => item.last_error)) && (
                      <span className="text-destructive" aria-label="Needs review">!</span>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="activity">Activity</TabsTrigger>
                  {accountRollup && <TabsTrigger value="accounts">Accounts</TabsTrigger>}
                </TabsList>
                {accountRollup && (
                  <TabsContent value="accounts" className="audiences-panel">
                    <Stats
                      items={[
                        { label: "Accounts", value: accountRollup.summary.account_count },
                        { label: "Signaling", value: accountRollup.summary.accounts_with_signals },
                        { label: "With decision makers", value: accountRollup.summary.accounts_with_decision_makers }
                      ]}
                    />
                    {accountRollup.accounts.length ? (
                      <List label="Accounts">
                        {accountRollup.accounts.slice(0, 12).map((account) => (
                          <ListRow
                            key={account.key}
                            title={account.company}
                            detail={[
                              `${account.contacts} contact${account.contacts === 1 ? "" : "s"}`,
                              account.decision_makers ? `${account.decision_makers} decision makers` : "",
                              `avg score ${account.avg_score}`,
                              `${account.email_coverage_pct}% email`,
                              `${account.phone_coverage_pct}% phone`,
                              account.signal_count ? `${account.signal_count} signals` : ""
                            ].filter(Boolean).join(" · ")}
                            meta={account.signal_weight > 0 ? <StatusBadge tone="accent">{account.signal_weight} intent</StatusBadge> : undefined}
                            trailing={account.profiles.slice(0, 4).map((profile) => (
                              <a
                                key={profile.lead_id}
                                href={`/leads/${profile.lead_id}`}
                                title={`${profile.name}${profile.title ? ` · ${profile.title}` : ""}`}
                                className="audiences-avatar"
                              >
                                {profile.name
                                  .split(/\s+/)
                                  .map((part) => part[0])
                                  .join("")
                                  .slice(0, 2)
                                  .toUpperCase()}
                              </a>
                            ))}
                          />
                        ))}
                      </List>
                    ) : (
                      <p className="audiences-note">No accounts in this audience yet.</p>
                    )}
                  </TabsContent>
                )}
                <TabsContent value="members" className="audiences-panel">
                  {members.isLoading && <Skeleton className="h-28 w-full" />}
                  {members.isError && (
                    <ErrorState
                      error={members.error}
                      retry={() => void members.refetch()}
                    />
                  )}
                  {!!members.data?.length && (
                    <List label="Members">
                      {members.data.map((member) => (
                        <AudienceMemberItem member={member} key={member.id} />
                      ))}
                    </List>
                  )}
                  {!members.isLoading && !members.data?.length && (!members.isError || offset > 0) && (
                      <div className="audiences-note">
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
                        variant="ghost"
                        disabled={!offset || members.isFetching}
                        onClick={() => setOffset(Math.max(0, offset - 100))}
                      >
                        Previous
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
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
                <TabsContent value="activity" className="audiences-panel">
                  {events.isLoading && <Skeleton className="h-28 w-full" />}
                  {events.isError && (
                    <ErrorState
                      error={events.error}
                      retry={() => void events.refetch()}
                    />
                  )}
                  {!!events.data?.length && (
                    <List label="Membership changes">
                      {events.data.map((event) => (
                        <ListRow
                          key={event.id}
                          icon={event.event_type === "entered" ? (
                            <ArrowDownLeft className="text-[var(--gtm-success)]" />
                          ) : (
                            <ArrowUpRight className="text-[var(--gtm-warning)]" />
                          )}
                          title={audienceSubject(event).name}
                          meta={`${event.event_type} · ${ago(event.created_at)}`}
                        />
                      ))}
                    </List>
                  )}
                  {!events.isLoading &&
                    !events.isError &&
                    !events.data?.length && (
                      <p className="audiences-note">No changes yet.</p>
                    )}
                </TabsContent>
                <TabsContent value="destinations" className="audiences-panel">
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
                    <p role="status" className="destination-muted">
                      Checking activation permissions…
                    </p>
                  )}
                  {activationAccess.isError && (
                    <div role="alert" className="destination-error">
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
                      <p role="status" className="destination-muted">
                        View only. Activation access is required to sync.
                      </p>
                    )}
                  <DestinationSetup
                    key={selected.id}
                    audience={selected}
                    catalog={destinationTypes}
                  />
                  {!!destinations.data?.length && (
                    <div className="destination-list">
                      {destinations.data.map((destination) => (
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
                    </div>
                  )}
                  {!destinations.isLoading &&
                    !destinations.isError &&
                    !destinations.data?.length && (
                      <p className="audiences-note">No destinations yet.</p>
                    )}
                </TabsContent>
              </Tabs>
            </div>
          )}
        </section>
      </PageContent>
    </div>
  )
}
