import { useState, useMemo, useCallback, useEffect } from "react"
import { useConfirm, usePrompt } from "@/components/dialog-provider"
import { useNavigate } from "react-router-dom"
import { toast } from "@/lib/notify"
import {
  ArrowUpDown, Mail, MoreHorizontal,
  Plus, Download, RefreshCw, Globe, Flame,
  SlidersHorizontal, Bookmark, X, GitMerge, Loader2, Sparkles, Star,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import {
  Popover, PopoverContent, PopoverTrigger,
} from "@/components/ui/popover"
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Badge } from "@/components/ui/badge"
import { DataTable, type DataTableColumnDef } from "@/components/data-table"
import { useLeads, useStats, useFilters, useUpdateStatus, useUpdateLead, useDeleteLead, useCollect, useAudiences, useCreateAudience, useDeleteAudience } from "@/lib/hooks"
import {
  downloadLeadsCSV, fetchSimilarLeads, runDedup, mergeDuplicates, bulkEnrich,
  type Lead, type SimilarLeads, type DedupResult, type DedupSuggestion,
} from "@/lib/api"
import { EditableCell } from "@/components/editable-cell"

const TIER_COLORS: Record<string, string> = {
  hot:          "text-red-400",
  warm:         "text-amber-400",
  cold:         "text-blue-400",
  unqualified:  "text-zinc-500",
}

const STATUS_DOT: Record<string, string> = {
  new:        "bg-blue-400",
  contacted:  "bg-amber-400",
  qualified:  "bg-emerald-400",
  lost:       "bg-red-400",
}

function ScoreBadge({ score, tier }: { score: number; tier: string }) {
  return (
    <span className={`text-xs font-semibold tabular-nums ${TIER_COLORS[tier] || TIER_COLORS.cold}`}>
      {score}
    </span>
  )
}

// ── Audiences (workspace-scoped, server-persisted dynamic segments) ──
type LeadFilters = {
  city: string; tier: string; status: string; source: string
  scoreMin: string; scoreMax: string; hasEmail: string; hasPhone: string
}
const EMPTY_FILTERS: LeadFilters = {
  city: "", tier: "", status: "", source: "",
  scoreMin: "", scoreMax: "", hasEmail: "", hasPhone: "",
}
function toAudienceFilters(f: LeadFilters): Record<string, unknown> {
  return {
    ...(f.city && { city: f.city }),
    ...(f.tier && { score_tier: f.tier }),
    ...(f.status && { status: f.status }),
    ...(f.source && { source: f.source }),
    ...(f.scoreMin && { min_score: Number(f.scoreMin) }),
    ...(f.scoreMax && { max_score: Number(f.scoreMax) }),
    ...(f.hasEmail && { has_email: f.hasEmail === "true" }),
    ...(f.hasPhone && { has_phone: f.hasPhone === "true" }),
  }
}

function fromAudienceFilters(filters: Record<string, unknown>): LeadFilters {
  const text = (key: string) => filters[key] == null ? "" : String(filters[key])
  return {
    city: text("city"), tier: text("score_tier"), status: text("status"), source: text("source"),
    scoreMin: text("min_score"), scoreMax: text("max_score"),
    hasEmail: text("has_email"), hasPhone: text("has_phone"),
  }
}

export default function LeadsPage() {
  const prompt = usePrompt()
  const confirm = useConfirm()
  const [collectOpen, setCollectOpen] = useState(false)
  const [audiencesOpen, setAudiencesOpen] = useState(false)
  const navigate = useNavigate()
  const [f, setF] = useState<LeadFilters>(EMPTY_FILTERS)
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("")
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250)
    return () => clearTimeout(timer)
  }, [search])
  const searching = search.trim() !== query
  const setFilter = (k: keyof LeadFilters, v: string) => setF(prev => ({ ...prev, [k]: v }))
  const [collectQuery, setCollectQuery] = useState("")
  const [selectedRows, setSelectedRows] = useState<Lead[]>([])
  const [similar, setSimilar] = useState<SimilarLeads | null>(null)
  const [similarOpen, setSimilarOpen] = useState(false)

  const openSimilar = useCallback(async (lead: Lead) => {
    setSimilarOpen(true)
    setSimilar(null)
    try { setSimilar(await fetchSimilarLeads(lead.id)) }
    catch { toast.error("Couldn't find similar leads") }
  }, [])

  // ── Dedup ──
  const [dedupOpen, setDedupOpen] = useState(false)
  const [dedupData, setDedupData] = useState<DedupResult | null>(null)
  const [dedupRunning, setDedupRunning] = useState(false)
  const [mergingId, setMergingId] = useState<number | null>(null)

  // Map UI filters → GET /api/leads query params (only non-empty).
  const filters: Record<string, string> = {
    limit: "500",
    order_by: "score DESC",
    ...(query && { search: query }),
    ...(f.city && { city: f.city }),
    ...(f.tier && { tier: f.tier }),
    ...(f.status && { status: f.status }),
    ...(f.source && { source: f.source }),
    ...(f.scoreMin && { score_min: f.scoreMin }),
    ...(f.scoreMax && { score_max: f.scoreMax }),
    ...(f.hasEmail && { has_email: f.hasEmail }),   // "true" | "false"
    ...(f.hasPhone && { has_phone: f.hasPhone }),
  }
  const activeFilterCount = Object.values(f).filter(Boolean).length

  const { data: leads, isLoading, isError, refetch } = useLeads(filters, { enabled: !searching })
  const { data: stats } = useStats()
  const { data: filterOptions } = useFilters()
  const { data: audiences = [] } = useAudiences()
  const createAudience = useCreateAudience()
  const deleteAudience = useDeleteAudience()
  const updateStatusMut = useUpdateStatus()
  const updateLeadMut = useUpdateLead()
  const deleteLeadMut = useDeleteLead()
  const collect = useCollect()

  const columns: DataTableColumnDef<Lead>[] = useMemo(() => [
    {
      accessorKey: "score",
      header: ({ column }) => (
        <Button variant="ghost" size="sm" onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}>
          Score <ArrowUpDown className="ml-1 size-3" />
        </Button>
      ),
      cell: ({ row }) => <ScoreBadge score={row.original.score} tier={row.original.score_tier} />,
      size: 56,
    },
    {
      accessorKey: "company",
      header: ({ column }) => (
        <Button variant="ghost" size="sm" onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}>
          Company <ArrowUpDown className="ml-1 size-3" />
        </Button>
      ),
      cell: ({ row }) => {
        const website = row.original.website
        let domain: string | undefined
        if (website) {
          try { domain = new URL(website.startsWith('http') ? website : `https://${website}`).hostname.replace('www.', '') } catch {}
        }
        return (
          <div className="max-w-[200px] flex items-center gap-1.5 truncate">
            {domain && (
              <Globe aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0 truncate">
              <EditableCell
                value={row.original.company}
                onSave={(v) => updateLeadMut.mutate({ id: row.original.id, fields: { company: v } })}
                className="font-medium text-xs"
              />
              {row.original.specialization && (
                <span className="text-xs text-muted-foreground/60 ml-1 truncate">{row.original.specialization}</span>
              )}
            </div>
          </div>
        )
      },
      size: 200,
    },
    {
      accessorKey: "city",
      header: "City",
      cell: ({ row }) => <span className="text-xs text-muted-foreground">{row.original.city || "—"}</span>,
      size: 90,
    },
    {
      accessorKey: "email",
      header: "Email",
      cell: ({ row }) => (
        <EditableCell
          value={row.original.email || ""}
          onSave={(v) => updateLeadMut.mutate({ id: row.original.id, fields: { email: v } })}
        />
      ),
    },
    {
      accessorKey: "phone",
      header: "Phone",
      cell: ({ row }) => (
        <EditableCell
          value={row.original.phone || ""}
          onSave={(v) => updateLeadMut.mutate({ id: row.original.id, fields: { phone: v } })}
        />
      ),
      size: 140,
    },
    {
      accessorKey: "website",
      header: "Web",
      cell: ({ row }) => row.original.website ? (
        <a
          aria-label={`Website for ${row.original.company}`}
          href={row.original.website}
          target="_blank"
          rel="noopener noreferrer"
          className="text-muted-foreground hover:text-foreground"
          onClick={(e) => e.stopPropagation()}
        >
          <Globe className="size-4" />
        </a>
      ) : null,
      size: 50,
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => {
        const s = row.original.status || "new"
        return (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={`size-1.5 rounded-full ${STATUS_DOT[s] || STATUS_DOT.new}`} />
            {s}
          </span>
        )
      },
      size: 72,
    },
    // ── Optional / rich columns (hidden by default; toggle via "Columns") ──
    {
      id: "industry",
      header: "Industry",
      cell: ({ row }) => <span className="text-xs text-muted-foreground truncate">{row.original.industry_tags || "—"}</span>,
      size: 130,
    },
    {
      id: "size",
      header: "Size",
      cell: ({ row }) => {
        const s = row.original.company_size || (row.original.employee_count_exact ? `${row.original.employee_count_exact}` : "")
        return <span className="text-xs text-muted-foreground">{s || "—"}</span>
      },
      size: 80,
    },
    {
      id: "founded",
      header: "Founded",
      cell: ({ row }) => <span className="text-xs text-muted-foreground tabular-nums">{row.original.founded_year || "—"}</span>,
      size: 70,
    },
    {
      id: "revenue",
      header: "Revenue",
      cell: ({ row }) => <span className="text-xs text-muted-foreground">{row.original.revenue_range || "—"}</span>,
      size: 100,
    },
    {
      id: "glassdoor",
      header: "Glassdoor",
      cell: ({ row }) => {
        const g = row.original.glassdoor_rating
        return g ? (
          <span className="inline-flex items-center gap-1 text-xs tabular-nums">
            <Star aria-hidden="true" className="size-3 fill-current text-[var(--t-color-orange9)]" />{g}
          </span>
        ) : <span className="text-xs text-muted-foreground">—</span>
      },
      size: 80,
    },
    {
      id: "contact",
      header: "Contact",
      cell: ({ row }) => <span className="text-xs text-muted-foreground truncate">{row.original.contact_person || "—"}</span>,
      size: 120,
    },
    {
      id: "linkedin",
      header: "LinkedIn",
      cell: ({ row }) => row.original.linkedin_url ? (
        <a href={row.original.linkedin_url} target="_blank" rel="noopener noreferrer"
           className="text-sky-500 hover:text-sky-400 text-xs" onClick={(e) => e.stopPropagation()}>in</a>
      ) : <span className="text-xs text-muted-foreground">—</span>,
      size: 60,
    },
    {
      id: "signals",
      header: "Signals",
      cell: ({ row }) => {
        const raw = row.original.hiring_signals
        let count = 0
        if (raw) {
          try { const v = JSON.parse(raw); count = Array.isArray(v) ? v.length : (typeof v === "object" && v ? Object.keys(v).length : (v ? 1 : 0)) }
          catch { count = String(raw).trim() ? 1 : 0 }
        }
        return count > 0
          ? <Badge variant="secondary" className="text-xs gap-0.5"><Flame className="size-2.5 text-red-400" />{count}</Badge>
          : <span className="text-xs text-muted-foreground">—</span>
      },
      size: 80,
    },
    {
      id: "actions",
      cell: ({ row }) => (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={`Actions for ${row.original.company}`} />}
            onClick={event => event.stopPropagation()}>
            <MoreHorizontal aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44" onClick={event => event.stopPropagation()}>
            <DropdownMenuItem onClick={() => navigate(`/leads/${row.original.id}`)}>Open lead</DropdownMenuItem>
            <DropdownMenuItem onClick={() => {
              updateStatusMut.mutate({ id: row.original.id, status: "contacted" }, { onError: () => toast.error("Could not update lead") })
            }}>
              Mark contacted
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => {
              updateStatusMut.mutate({ id: row.original.id, status: "qualified" }, { onError: () => toast.error("Could not update lead") })
            }}>
              Mark qualified
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => openSimilar(row.original)}>
              Find similar
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive"
              onClick={async () => {
                if (!await confirm({ title: `Delete lead “${row.original.company}”?`, description: "This cannot be undone.", confirmLabel: "Delete lead", destructive: true })) return
                deleteLeadMut.mutate(row.original.id, { onError: () => toast.error("Could not delete lead") })
              }}
            >
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ),
      size: 50,
    },
  ], [updateStatusMut, deleteLeadMut, updateLeadMut, openSimilar, confirm, navigate])

  const handleCollect = () => {
    if (!collectQuery.trim() || collect.isPending) return
    const query = collectQuery.trim()
    collect.mutate({ query }, {
      onSuccess: (result) => {
        if (!result.ok) return
        toast.success(`Collection started: "${query}"`)
        setCollectQuery("")
        setCollectOpen(false)
      },
      onError: (error) => toast.error(error.message || "Could not start collection"),
    })
  }

  const saveCurrentSegment = async () => {
    const name = (await prompt({ title: "Save audience", description: "Name this audience so you can reapply these filters later.", label: "Audience name", confirmLabel: "Save audience" }))?.trim()
    if (!name) return
    try {
      const audience = await createAudience.mutateAsync({ name, filters: toAudienceFilters(f) })
      toast.success(`Saved audience "${name}" with ${audience.member_count} members`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save audience")
    }
  }
  const applySegment = (id: string) => {
    const audience = audiences.find(a => a.id === id)
    if (audience) {
      setSearch("")
      setF(fromAudienceFilters(audience.filters))
    }
  }
  const deleteSegment = async (id: string, name: string) => {
    if (!await confirm({ title: `Delete audience “${name}”?`, confirmLabel: "Delete audience", destructive: true })) return
    try { await deleteAudience.mutateAsync(id); toast.success("Audience deleted") }
    catch { toast.error("Could not delete audience") }
  }

  const runDedupNow = async () => {
    setDedupRunning(true); setDedupData(null)
    const params: Record<string, string> = { limit: "2000" }
    if (query) params.search = query
    if (f.city) params.city = f.city
    if (f.source) params.source = f.source
    if (f.tier) params.tier = f.tier
    try { setDedupData(await runDedup(params)) }
    catch { toast.error("Dedup failed") }
    finally { setDedupRunning(false) }
  }
  const openDedup = () => { setDedupOpen(true); runDedupNow() }
  const doMerge = async (s: DedupSuggestion) => {
    setMergingId(s.master_id)
    try {
      await mergeDuplicates(s.master_id, s.duplicate_ids)
      setDedupData(prev => prev && {
        ...prev,
        merge_suggestions: prev.merge_suggestions.filter(x => x.master_id !== s.master_id),
      })
      toast.success(`Merged ${s.duplicate_ids.length} into ${s.master_company}`)
      refetch()
    } catch { toast.error("Merge failed") }
    finally { setMergingId(null) }
  }

  const toolbar = (
    <>
      {/* Advanced filters */}
      <Popover>
        <PopoverTrigger
          render={<Button variant="outline" className="max-sm:px-2" />}
        >
          <SlidersHorizontal className="size-3" />
          Filters
          {activeFilterCount > 0 && (
            <span className="ml-0.5 rounded-full bg-primary/15 text-primary px-1.5 text-xs font-medium">{activeFilterCount}</span>
          )}
        </PopoverTrigger>
        <PopoverContent align="end" className="w-64 max-h-[min(80dvh,var(--available-height))] overflow-y-auto space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium">Filters</span>
            {activeFilterCount > 0 && (
              <Button type="button" variant="ghost" size="xs" onClick={() => setF(EMPTY_FILTERS)}>
                <X aria-hidden="true" /> Clear
              </Button>
            )}
          </div>

          {filterOptions?.cities && (
            <Select value={f.city || "all"} onValueChange={(v) => setFilter("city", v === "all" ? "" : v ?? "")}>
              <SelectTrigger aria-label="City" className="w-full text-xs">
                <SelectValue placeholder="All cities" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All cities</SelectItem>
                {filterOptions.cities.map(c => (
                  <SelectItem key={c} value={c}>{c}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {filterOptions?.tiers && (
            <Select value={f.tier || "all"} onValueChange={(v) => setFilter("tier", v === "all" ? "" : v ?? "")}>
              <SelectTrigger aria-label="Tier" className="w-full text-xs">
                <SelectValue placeholder="All tiers" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All tiers</SelectItem>
                {filterOptions.tiers.map(t => (
                  <SelectItem key={t} value={t}>{t}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <label className="block">Status
            <Select value={f.status || "all"} onValueChange={(v) => setFilter("status", v === "all" ? "" : (v ?? ""))}>
              <SelectTrigger className="h-7 mt-0.5"><SelectValue placeholder="Any" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Any</SelectItem>
                {(filterOptions?.statuses ?? ["new","contacted","qualified","negotiating","converted","dead"]).map(s => (
                  <SelectItem key={s} value={s}>{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>

          {filterOptions?.sources && (
            <label className="block">Source
              <Select value={f.source || "all"} onValueChange={(v) => setFilter("source", v === "all" ? "" : (v ?? ""))}>
                <SelectTrigger className="h-7 mt-0.5"><SelectValue placeholder="Any" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Any</SelectItem>
                  {filterOptions.sources.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>
          )}

          <div className="flex gap-2">
            <label className="flex-1">Score ≥
              <Input type="number" min={0} max={100} value={f.scoreMin}
                     onChange={e => setFilter("scoreMin", e.target.value)} className="h-7 mt-0.5" />
            </label>
            <label className="flex-1">Score ≤
              <Input type="number" min={0} max={100} value={f.scoreMax}
                     onChange={e => setFilter("scoreMax", e.target.value)} className="h-7 mt-0.5" />
            </label>
          </div>

          <label className="block">Email
            <Select value={f.hasEmail || "any"} onValueChange={(v) => setFilter("hasEmail", v === "any" ? "" : (v ?? ""))}>
              <SelectTrigger className="h-7 mt-0.5"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Any</SelectItem>
                <SelectItem value="true">Has email</SelectItem>
                <SelectItem value="false">Missing email</SelectItem>
              </SelectContent>
            </Select>
          </label>

          <label className="block">Phone
            <Select value={f.hasPhone || "any"} onValueChange={(v) => setFilter("hasPhone", v === "any" ? "" : (v ?? ""))}>
              <SelectTrigger className="h-7 mt-0.5"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Any</SelectItem>
                <SelectItem value="true">Has phone</SelectItem>
                <SelectItem value="false">Missing phone</SelectItem>
              </SelectContent>
            </Select>
          </label>
          {stats && <details className="text-muted-foreground">
            <summary className="cursor-pointer">All {stats.total} leads</summary>
            <dl className="mt-2 grid grid-cols-2 gap-y-1 tabular-nums">
              <dt>Hot</dt><dd>{stats.by_tier?.hot ?? 0}</dd>
              <dt>Warm</dt><dd>{stats.by_tier?.warm ?? 0}</dd>
              <dt>Cold</dt><dd>{stats.by_tier?.cold ?? 0}</dd>
              <dt>With email</dt><dd>{stats.enrichment?.with_email ?? 0}</dd>
              <dt>With phone</dt><dd>{stats.enrichment?.with_phone ?? 0}</dd>
            </dl>
          </details>}
        </PopoverContent>
      </Popover>
      <Popover open={audiencesOpen} onOpenChange={setAudiencesOpen}>
        <PopoverTrigger render={<Button variant="ghost" size="icon" aria-label="Audiences" title="Audiences" />}>
          <Bookmark aria-hidden="true" />
        </PopoverTrigger>
        <PopoverContent aria-label="Audiences" align="start" className="max-h-[min(80dvh,var(--available-height))] overflow-y-auto">
          <Button onClick={() => { setAudiencesOpen(false); void saveCurrentSegment() }} disabled={!activeFilterCount}>Save filters as audience</Button>
          {audiences.map(audience => (
            <div key={audience.id} className="flex items-center gap-1">
              <Button variant="ghost" className="min-w-0 flex-1 justify-start" onClick={() => { applySegment(audience.id); setAudiencesOpen(false) }}>
                <span className="truncate">{audience.name}</span> ({audience.member_count})
              </Button>
              <Button variant="ghost" size="icon" aria-label={`Delete ${audience.name}`} disabled={deleteAudience.isPending}
                onClick={() => { setAudiencesOpen(false); void deleteSegment(audience.id, audience.name) }}>
                <X aria-hidden="true" />
              </Button>
            </div>
          ))}
        </PopoverContent>
      </Popover>
      <Popover open={collectOpen} onOpenChange={setCollectOpen}>
        <PopoverTrigger render={<Button className="ml-auto max-sm:px-2" />}>
          <Plus aria-hidden="true" /> Collect
        </PopoverTrigger>
        <PopoverContent align="end" aria-label="Collect leads">
          <Input placeholder="Search for leads" aria-label="Collect leads" value={collectQuery}
            disabled={collect.isPending} onChange={event => setCollectQuery(event.target.value)}
            onKeyDown={event => event.key === "Enter" && !event.nativeEvent.isComposing && handleCollect()} />
          <Button onClick={handleCollect} disabled={collect.isPending || !collectQuery.trim()}>
            {collect.isPending ? "Starting…" : "Start collection"}
          </Button>
        </PopoverContent>
      </Popover>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label="More lead actions" title="More lead actions" />}>
          <MoreHorizontal aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem disabled={searching} onClick={openDedup}><GitMerge /> Find duplicates</DropdownMenuItem>
          <DropdownMenuItem disabled={searching} onClick={() => void refetch()}><RefreshCw /> Refresh leads</DropdownMenuItem>
          <DropdownMenuItem disabled={searching} onClick={() => void downloadLeadsCSV({ ...filters, scope: "list" }).catch(() => toast.error("Couldn’t export leads"))}>
            <Download /> Export leads as CSV
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )

  return (
    <div className="workbench-page h-full overflow-hidden">
      <h1 className="sr-only" tabIndex={-1} data-page-title>Legacy data</h1>
      {isError && <p role="alert" className="px-3 py-2 text-sm">Could not refresh leads. <Button variant="outline" onClick={() => void refetch()}>Retry</Button></p>}
      <DataTable
        columns={columns}
        data={searching ? [] : leads ?? []}
        serverSearch={{ value: search, onChange: setSearch }}
        searchPlaceholder="Search leads"
        toolbarActions={toolbar}
        emptyState={searching || isLoading ? "Loading leads…" : isError ? "Leads unavailable" : undefined}
        onRowClick={lead => navigate(`/leads/${lead.id}`)}
        enableSelection
        onSelectionChange={setSelectedRows}
        columnVisibilityKey="yupcha:leadCols"
        initialColumnVisibility={{
          industry: false, size: false, founded: false, revenue: false,
          glassdoor: false, contact: false, linkedin: false, signals: false,
        }}
      />

      {/* Bulk Actions Bar */}
      {selectedRows.length > 0 && (
        <div className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-lg border bg-background px-3 py-2 shadow-lg">
          <span className="text-sm font-medium">{selectedRows.length} selected</span>
          <Separator orientation="vertical" className="h-4" />
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" size="sm" className="gap-1" />}>
              <Sparkles className="size-3.5" /> Enrich
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onClick={() => {
                const ids = selectedRows.map(r => r.id)
                bulkEnrich(ids, "find_emails")
                  .then(res => toast.success(`Finding emails for ${res.count} leads…`))
                  .catch(() => toast.error("Bulk enrich failed"))
              }}>
                Find emails
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => {
                const ids = selectedRows.map(r => r.id)
                bulkEnrich(ids, "scrape_website")
                  .then(res => toast.success(`Scraping websites for ${res.count} leads…`))
                  .catch(() => toast.error("Bulk enrich failed"))
              }}>
                Scrape websites
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              selectedRows.forEach(r => updateStatusMut.mutate({ id: r.id, status: "contacted" }))
              toast.success(`${selectedRows.length} leads marked as contacted`)
            }}
          >
            Mark Contacted
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              selectedRows.forEach(r => updateStatusMut.mutate({ id: r.id, status: "qualified" }))
              toast.success(`${selectedRows.length} leads marked as qualified`)
            }}
          >
            Mark Qualified
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => {
              selectedRows.forEach(r => deleteLeadMut.mutate(r.id))
              toast.success(`${selectedRows.length} leads deleted`)
              setSelectedRows([])
            }}
          >
            Delete
          </Button>
        </div>
      )}

      {/* Dedup dialog */}
      <Dialog open={dedupOpen} onOpenChange={setDedupOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle className="text-sm">Find &amp; merge duplicates</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground -mt-1">
            Scans up to 2,000 leads matching the search, city, source and tier.
          </p>
          {dedupRunning ? (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground justify-center">
              <Loader2 className="size-4 animate-spin" /> Scanning for duplicates…
            </div>
          ) : !dedupData ? null : dedupData.merge_suggestions.length === 0 ? (
            <p className="text-sm text-muted-foreground py-3">
              No duplicates found in {dedupData.scanned ?? dedupData.stats.total_leads} scanned leads.
            </p>
          ) : (
            <>
              <div className="text-xs text-muted-foreground">
                {dedupData.stats.duplicates_found} duplicates in {dedupData.stats.clusters} clusters
                {" · "}scanned {dedupData.scanned ?? dedupData.stats.total_leads}
              </div>
              <div className="max-h-[55vh] overflow-auto space-y-1.5">
                {dedupData.merge_suggestions.map(s => (
                  <div key={s.master_id} className="flex items-center gap-2 rounded-md border p-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium truncate">
                        {s.master_company}
                        <span className="ml-1.5 text-xs text-emerald-400">{Math.round(s.confidence * 100)}% match</span>
                      </div>
                      <div className="text-xs text-muted-foreground truncate">
                        merges {s.duplicate_ids.length}: {s.duplicate_companies.join(", ")}
                      </div>
                    </div>
                    <Button size="sm" variant="outline" className="h-7 text-xs px-2 shrink-0"
                            disabled={mergingId === s.master_id}
                            onClick={() => doMerge(s)}>
                      {mergingId === s.master_id ? <Loader2 className="size-3 animate-spin" /> : <GitMerge className="size-3" />}
                      Merge
                    </Button>
                  </div>
                ))}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Similar leads dialog */}
      <Dialog open={similarOpen} onOpenChange={setSimilarOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-sm">
              {similar ? `Leads similar to ${similar.reference}` : "Finding similar leads…"}
            </DialogTitle>
          </DialogHeader>
          {!similar ? (
            <div className="space-y-2 py-2">
              {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}
            </div>
          ) : similar.similar_leads.length === 0 ? (
            <p className="text-sm text-muted-foreground py-3">No similar leads found.</p>
          ) : (
            <div className="max-h-[60vh] overflow-auto divide-y">
              {similar.similar_leads.map(l => (
                <button
                  key={l.id}
                  onClick={() => { setSimilarOpen(false); navigate(`/leads/${l.id}`) }}
                  className="flex items-center gap-3 w-full text-left py-2 px-1 hover:bg-muted/50 rounded transition-colors"
                >
                  <ScoreBadge score={l.score} tier={l.score_tier} />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate">{l.company}</div>
                    <div className="text-xs text-muted-foreground truncate">
                      {[l.city, l.specialization].filter(Boolean).join(" · ") || "—"}
                    </div>
                  </div>
                  {l.email && <Mail className="size-3 text-emerald-500 shrink-0" />}
                </button>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
