import { useEffect, useRef, useState } from "react"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { ArrowLeft, ChevronDown, ExternalLink, Search } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { factText, recordLocation, safeExternalURL } from "@/features/records/collection/facts"
import { useRole } from "@/lib/automation-hooks"
import { fetchRecordPage, recordAPI, type SharedRecord } from "@/lib/records"
import { companySearch, companySignal, matchesCompany } from "./company-search"

function CompanyResult({ record, draftWorkspace }: { record: SharedRecord; draftWorkspace?: string }) {
  const f = record.fields
  const name = factText(f.name) || factText(f.domain) || "Unnamed company"
  const context = [factText(f.industry) || factText(f.sector), recordLocation(record) || factText(f.location)].filter(Boolean)
  const signal = companySignal(record)
  const hiring = !!factText(f.hiring_signals)
  const date = factText(hiring ? f.hiring_signals_date : f.why_now_date)
  const signalSource = safeExternalURL(factText(hiring ? f.hiring_source_url : f.why_now_source_url))
  const research = safeExternalURL(factText(f.research_source_url))
  const source = research || safeExternalURL(factText(f.source_url))
  const description = factText(f.description) || factText(f.business_units)
  return <li className="border-t first:border-0">
    <details className="group">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 px-4 py-3 focus-visible:outline-ring">
        <span className="min-w-0 flex-1">
          <strong className="block truncate font-medium">{name}</strong>
          {context.length > 0 && <span className="block truncate text-xs text-muted-foreground">{context.join(" · ")}</span>}
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="space-y-2 px-4 pb-4 [overflow-wrap:anywhere]">
        {description && <p>{description}</p>}
        {signal && <div>
          <p>{signal}</p>
          <div className="text-xs text-muted-foreground">
            {date && <span>{date} · </span>}
            {signalSource ? <Source href={signalSource} label="Signal source" /> : "Signal source missing"}
          </div>
        </div>}
        {source
          ? <div className="flex flex-wrap items-center gap-2">
            <Source href={source} label={research ? "Research source" : "Company source"} />
            {research && factText(f.research_checked_at) && <span className="text-xs text-muted-foreground">
              Checked {factText(f.research_checked_at)}
            </span>}
          </div>
          : !signalSource && !signal && <p className="text-muted-foreground">No source saved.</p>}
        {factText(f.outreach_draft) && <blockquote className="border-l-2 pl-3 text-muted-foreground">{factText(f.outreach_draft)}</blockquote>}
        <div className="flex flex-wrap gap-2">
          <Link className={buttonVariants({ variant: "outline" })} to={`/companies?record=${encodeURIComponent(record.id)}`}>Open company</Link>
          {draftWorkspace && <Link className={buttonVariants()}
            to={{ pathname: "/outreach", search: "?" + new URLSearchParams({ company: record.id, workspace: draftWorkspace }) }}>
            Draft outreach
          </Link>}
        </div>
      </div>
    </details>
  </li>
}

function Source({ href, label }: { href: string; label: string }) {
  return <a href={href} target="_blank" rel="noopener noreferrer"
    className="inline-flex min-h-8 items-center gap-1 text-sm underline underline-offset-4">
    {label} <ExternalLink className="size-3" aria-hidden="true" />
  </a>
}

export function SavedCompanies({ query, noModel, workspace, onSearch, onClose }: {
  query: string; noModel: boolean; workspace: string; onSearch: (query: string) => void; onClose: () => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [input, setInput] = useState(query)
  useEffect(() => { field.current?.focus() }, [])
  const plan = companySearch(query)
  const { canAdmin } = useRole()
  const access = useQuery({
    queryKey: ["record-access", workspace],
    queryFn: ({ signal }) => recordAPI<{ can_write: boolean }>("records/access", undefined, "GET", signal),
    staleTime: 30000,
    retry: false
  })
  // The server searches all saved field values. Apply the remaining constraints
  // locally, and make each additional page an explicit decision on large lists.
  const search = plan.location.split(",")[0] || plan.terms[0] || ""
  const results = useInfiniteQuery({
    queryKey: ["assistant-companies", workspace, search],
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) => {
      const page = await fetchRecordPage("company", {
        limit: 100, offset: pageParam, search, sort: "name", direction: "asc"
      }, signal)
      if (page.offset !== pageParam || (!page.records.length && page.offset < page.total)) {
        throw new Error("Company page is incomplete.")
      }
      return page
    },
    getNextPageParam: last => {
      const next = last.offset + last.records.length
      return last.records.length && next < last.total ? next : undefined
    },
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false
  })
  const rows = results.data?.pages.flatMap(page => page.records) ?? []
  const unique = new Map(rows.map(record => [record.id, record]))
  const matches = [...unique.values()].filter(record => matchesCompany(plan, record)).slice(0, plan.limit)
  const more = results.hasNextPage && matches.length < plan.limit
  const filters = [...plan.terms, plan.location, plan.hiring && ("Hiring " + plan.role).trim()].filter(Boolean)
  const canDraft = canAdmin && access.data?.can_write === true
  function submit() {
    if (input.trim() === query) void results.refetch()
    else onSearch(input.trim())
  }
  return <section className="mx-auto w-full max-w-2xl space-y-4 px-3 py-6 text-sm" aria-labelledby="saved-companies-heading">
    <div className="flex items-center gap-2">
      <Button size="icon" variant="ghost" aria-label="Back to chat" onClick={onClose}><ArrowLeft /></Button>
      <h1 id="saved-companies-heading" className="text-lg font-semibold">Saved companies</h1>
      <span className="ml-auto text-muted-foreground">$0</span>
    </div>
    <form className="gtm-composer-box rounded-2xl p-3" onSubmit={event => { event.preventDefault(); submit() }}>
      <textarea ref={field} value={input} onChange={event => setInput(event.target.value)}
        aria-label="Search saved companies" placeholder="Find 50 SaaS companies hiring engineers in London"
        rows={4} className="block min-h-16 max-h-40 w-full resize-y rounded-md px-1 py-1 text-base [field-sizing:content] focus-visible:outline-ring"
        onKeyDown={event => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            submit()
          }
        }} />
      <div className="flex items-center justify-between gap-3 pt-2">
        <span className="text-xs text-muted-foreground">{noModel ? "No AI connected" : "Workspace only"} · No live lookup</span>
        <Button type="submit"><Search />Search</Button>
      </div>
    </form>
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span role="status">{results.isFetching ? "Searching…" : results.data && `${matches.length} shown · Limit ${plan.limit}`}</span>
      {filters.map((filter, index) => <span key={index} className="max-w-full rounded-md bg-muted px-2 py-1 [overflow-wrap:anywhere]">{filter}</span>)}
    </div>
    {matches.length > 0 && canDraft && <p className="text-sm text-muted-foreground">
      Open a company to draft from saved details, one at a time.
    </p>}
    {matches.length > 0 && <ul className="rounded-2xl border bg-background" aria-label="Matching companies">
      {matches.map(record => <CompanyResult key={record.id} record={record}
        draftWorkspace={canDraft ? workspace : undefined} />)}
    </ul>}
    {results.isError ? <div role="alert" className="flex flex-wrap items-center gap-2">
      Could not load companies.
      <Button variant="outline" onClick={() => void (results.isFetchNextPageError ? results.fetchNextPage() : results.refetch())}>Retry</Button>
    </div> : more ? <div className="flex flex-wrap items-center gap-2">
      <span>{rows.length} of {results.data?.pages[0].total} candidates checked</span>
      <Button variant="outline" disabled={results.isFetching} onClick={() => void results.fetchNextPage()}>Check more</Button>
    </div> : results.data && !matches.length && <p>{filters.length ? "No saved matches. Try fewer keywords." : "No companies saved yet."}</p>}
    <div className="flex flex-wrap gap-2">
      <Link className={buttonVariants({ variant: "outline" })} to="/search"
        state={{ workspace, companyQuery: filters.join(" ") }}>Find new companies</Link>
      <Link className={buttonVariants({ variant: "ghost" })} to="/workbooks">Open workbooks</Link>
      {noModel && canAdmin && <Link className={buttonVariants({ variant: "ghost" })} to="/settings?tab=providers">Connect AI</Link>}
      {!matches.length && access.data?.can_write === true &&
        <Link className={buttonVariants({ variant: "ghost" })} to="/companies?import=1">Import a CSV</Link>}
    </div>
  </section>
}
