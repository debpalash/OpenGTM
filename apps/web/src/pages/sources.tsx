import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { SectionDisclosure } from "@/components/section-disclosure"
import { useConfirm } from "@/components/dialog-provider"
import { downloadData } from "@/lib/records"
import { NativeSelect } from "@/components/ui/native-select"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import "./sources.css"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  PageHeader,
  ErrorState,
  ViewState
} from "@/design-system/patterns/workbench"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription
} from "@/components/ui/dialog"
import { getActiveWorkspace } from "@/lib/auth"
import { useAuth } from "@/lib/auth-context"
import { Switch } from "@/components/ui/switch"
import { SourceLogo } from "@/components/source-logo"
import {
  ChevronDown,
  Loader2,
  Search,
  MapPin,
  BookOpen,
  Briefcase,
  BarChart3,
  Users,
  Rocket,
  Globe,
  Database,
  Zap,
  Phone,
  Package,
  Star,
  UserCheck,
  Landmark,
  FileText,
  Newspaper,
  TrendingUp,
  Award,
  CheckCircle,
  Grid3X3 as Grid,
  Monitor,
  Cpu,
  Book,
  MessageCircle,
  Shield,
  Factory,
  Activity,
  Compass,
  List,
  Users2,
  Trophy,
  ShoppingBag,
  Store,
  BriefcaseBusiness,
  FolderOpen,
  CircleDollarSign,
  ClipboardList,
  Puzzle,
  ShieldCheck,
  Handshake,
  Code,
  ShoppingCart,
  type LucideIcon
} from "lucide-react"
import { toast } from "@/lib/notify"

const API_BASE = import.meta.env.VITE_API_URL || ""

// Map icon name strings from the API to Lucide components
const ICON_MAP: Record<string, LucideIcon> = {
  search: Search,
  "map-pin": MapPin,
  "book-open": BookOpen,
  briefcase: Briefcase,
  "bar-chart-3": BarChart3,
  users: Users,
  rocket: Rocket,
  globe: Globe,
  database: Database,
  zap: Zap,
  phone: Phone,
  package: Package,
  star: Star,
  "user-check": UserCheck,
  landmark: Landmark,
  "file-text": FileText,
  newspaper: Newspaper,
  "trending-up": TrendingUp,
  award: Award,
  "check-circle": CheckCircle,
  grid: Grid,
  monitor: Monitor,
  cpu: Cpu,
  book: Book,
  "message-circle": MessageCircle,
  shield: Shield,
  factory: Factory,
  activity: Activity,
  compass: Compass,
  "shopping-bag": ShoppingBag,
  store: Store,
  list: List,
  "users-2": Users2,
  trophy: Trophy,
  "globe-2": Globe,
  linkedin: Briefcase,
  facebook: Users
}

// Category display config
const CATEGORY_CONFIG: Record<string, { label: string; icon: LucideIcon }> = {
  core: { label: "Core Search Engines", icon: Zap },
  india_b2b: { label: "India — B2B Marketplaces", icon: Store },
  india_review: { label: "India — Review & Rating Sites", icon: Star },
  india_jobs: { label: "India — Job Portals", icon: BriefcaseBusiness },
  india_gov: { label: "India — Government & Registry", icon: Landmark },
  india_startup: { label: "India — Startup Ecosystem", icon: Rocket },
  india_directory: { label: "India — More Directories", icon: FolderOpen },
  global_tech: { label: "Global — IT/Tech Directories", icon: Monitor },
  global_directory: { label: "Global — Business Directories", icon: BookOpen },
  global_startup: {
    label: "Global — Startup & Funding",
    icon: CircleDollarSign
  },
  global_jobs: { label: "Global — Job Boards", icon: ClipboardList },
  saas_directory: { label: "Product / SaaS Directories", icon: Puzzle },
  trust_review: { label: "Trust & Review Platforms", icon: ShieldCheck },
  freelance: { label: "Freelance & Service Marketplaces", icon: Handshake },
  developer: { label: "Developer & Tech Communities", icon: Code },
  news: { label: "News & Media Sources", icon: Newspaper },
  social: { label: "Social & Professional Networks", icon: Globe },
  ecommerce: { label: "E-Commerce & Marketplace Sellers", icon: ShoppingCart },
  europe: { label: "Europe — Directories", icon: MapPin },
  generic: { label: "Generic Search Patterns", icon: Search }
}

interface Source {
  id: string
  name: string
  icon: string
  description: string
  enabled: boolean
  strategy: string
  category?: string
}

interface SearchCheck {
  name: string
  state: "healthy" | "degraded" | "auto_disabled"
  last_probe_at: string | null
  last_ok_at: string | null
  last_outage_at: string | null
  last_yield: number | null
  manual_override: boolean
}

async function loadChecks({ signal }: { signal: AbortSignal }) {
  const response = await fetch(`${API_BASE}/api/settings/sources/health`, { signal })
  if (!response.ok) throw new Error("Search checks unavailable")
  const result = await response.json()
  if (!Array.isArray(result?.sources) || result.error ||
      typeof result.enforce !== "boolean" || typeof result.probe_enabled !== "boolean")
    throw new Error("Search checks unavailable")
  return {
    scheduled: result.probe_enabled as boolean,
    enforce: result.enforce as boolean,
    rows: new Map<string, SearchCheck>(result.sources.map((row: SearchCheck) => [row.name, row]))
  }
}

function checkLabel(check: SearchCheck | undefined, enforce: boolean) {
  if (check?.state === "auto_disabled") return enforce ? "Auto-skipped" : "Flagged"
  if (check?.state === "degraded") return "Degraded"
  if (!check?.last_probe_at || check.last_yield == null) return "Not checked"
  if (check.last_probe_at === check.last_outage_at) return "Outage"
  if (!check.last_yield) return "No hits"
  return `${check.last_yield} ${check.last_yield === 1 ? "hit" : "hits"}`
}

// The source health API returns UTC timestamps without a zone.
function checkTime(value: string) {
  return value.slice(0, 16).replace("T", " ") + " UTC"
}

export default function SourcesPage() {
  const { user } = useAuth()
  const canManage = user?.is_admin || user?.role === "admin" || user?.role === "superadmin"
  const workspace = getActiveWorkspace()
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ["source-settings", workspace],
    queryFn: async ({ signal }) => {
      const response = await fetch(`${API_BASE}/api/settings/sources`, {
        signal
      })
      if (!response.ok) throw new Error("Could not load data sources.")
      const value = await response.json()
      if (!Array.isArray(value))
        throw new Error("Data sources returned an invalid response.")
      return value as Source[]
    }
  })
  const sources = query.data ?? []
  const confirm = useConfirm()
  const health = useQuery({
    queryKey: ["source-health", workspace],
    queryFn: loadChecks,
    enabled: sources.length > 0,
    retry: false
  })
  const checks = health.isError ? undefined : health.data
  function refreshChecks() {
    return client.invalidateQueries({ queryKey: ["source-health", workspace] })
  }
  function needsReview(source: Source) {
    const row = checks?.rows.get(source.id)
    return !!row && (row.state !== "healthy" || row.last_yield === 0)
  }
  let reviewed = 0
  let flagged = 0
  if (checks) {
    for (const source of sources) {
      if (checks.rows.get(source.id)?.last_probe_at) reviewed++
      if (needsReview(source)) flagged++
    }
  }
  function exportReport() {
    if (!checks) return
    const report = {
      exported_at: new Date().toISOString(),
      scope: "Server discovery settings and last search checks, not verified leads",
      probe_enabled: checks.scheduled,
      enforce: checks.enforce,
      sources: sources.map(({ id, name, strategy, enabled }) => ({
        id, name, strategy, enabled, check: checks.rows.get(id) ?? null
      }))
    }
    downloadData(JSON.stringify(report, null, 2), "opengtm-source-checks.json")
  }
  const navigate = useNavigate()
  const [search, setSearch] = useState("")
  const [status, setStatus] = useState("all")
  const [category, setCategory] = useState("all")
  const [toggling, setToggling] = useState<Set<string>>(new Set())
  const [confirmAll, setConfirmAll] = useState(false)
  const [bulkBusy, setBulkBusy] = useState(false)
  async function resetCheck(source: Source) {
    if (!canManage || !await confirm({
      title: `Reset checks for ${source.name}?`,
      description: "Clears failures, automatic skips and manual overrides across all workspaces. Keeps the last search result. No search runs now.",
      confirmLabel: "Reset checks"
    }) || workspace !== getActiveWorkspace()) return
    setToggling(previous => new Set(previous).add(source.id))
    try {
      const response = await fetch(`${API_BASE}/api/settings/sources/${encodeURIComponent(source.id)}/health/reset`, { method: "POST" })
      if (!response.ok || (await response.json()).name !== source.id) throw new Error("Reset failed")
      await refreshChecks()
      if (workspace === getActiveWorkspace()) toast.success(`${source.name} checks reset`)
    } catch {
      if (workspace === getActiveWorkspace()) toast.error("Could not reset search checks.")
    } finally {
      setToggling(previous => {
        const next = new Set(previous)
        next.delete(source.id)
        return next
      })
    }
  }
  async function handleToggle(
    sourceId: string,
    enabled: boolean,
    quiet = false
  ) {
    if (!canManage || workspace !== getActiveWorkspace()) return false
    setToggling((previous) => new Set(previous).add(sourceId))
    try {
      const response = await fetch(
        `${API_BASE}/api/settings/sources/${encodeURIComponent(sourceId)}?enabled=${enabled}`,
        { method: "PUT" }
      )
      if (!response.ok)
        throw new Error(
          `Could not ${enabled ? "enable" : "disable"} this source (${response.status}).`
        )
      const saved = await response.json().catch(() => null)
      if (saved?.id !== sourceId || saved.enabled !== enabled)
        throw new Error("Could not confirm the source change. Refresh and try again.")
      if (workspace !== getActiveWorkspace()) return false
      client.setQueryData<Source[]>(
        ["source-settings", workspace],
        (previous) =>
          previous?.map((source) =>
            source.id === sourceId ? { ...source, enabled } : source
          )
      )
      if (!quiet && enabled) void refreshChecks()
      if (!quiet)
        toast.success(
          `${sources.find((source) => source.id === sourceId)?.name || sourceId} ${enabled ? "enabled" : "disabled"}`
        )
      return true
    } catch (cause) {
      if (!quiet && workspace === getActiveWorkspace())
        toast.error(
          cause instanceof Error ? cause.message : "Could not save source."
        )
      return false
    } finally {
      setToggling((previous) => {
        const next = new Set(previous)
        next.delete(sourceId)
        return next
      })
    }
  }
  const needle = search.trim().toLowerCase()
  const statusMatches = sources.filter(
    (source) =>
      (status === "all" ||
        (status === "enabled" && source.enabled) ||
        (status === "disabled" && !source.enabled) ||
        (status === "review" && needsReview(source)) ||
        (status === "unchecked" && checks && !checks.rows.get(source.id)?.last_probe_at) ||
        (status === "manual" && checks?.rows.get(source.id)?.manual_override)) &&
      (!needle ||
        `${source.name} ${source.description}`.toLowerCase().includes(needle))
  )
  const visible = statusMatches.filter(
    (source) => category === "all" || (source.category || "other") === category
  )
  const disabledSources = visible.filter((source) => !source.enabled)
  const canEnableAll = canManage && query.isSuccess && !query.isFetching &&
    !bulkBusy && toggling.size === 0 && disabledSources.length > 0
  async function enableAll() {
    if (!canEnableAll) return
    setBulkBusy(true)
    let succeeded = 0
    for (const source of disabledSources) {
      if (workspace !== getActiveWorkspace()) break
      if (await handleToggle(source.id, true, true)) succeeded++
    }
    if (succeeded) void refreshChecks()
    setBulkBusy(false)
    setConfirmAll(false)
    if (workspace !== getActiveWorkspace()) return
    toast[succeeded === disabledSources.length ? "success" : "error"](
      `${succeeded} of ${disabledSources.length} sources enabled${succeeded < disabledSources.length ? ". Review the remaining disabled sources and retry." : "."}`
    )
  }
  const activeCount = sources.filter((s) => s.enabled).length

  // Only offer categories that match the current search and status.
  const categoryCounts: Record<string, number> = {}
  for (const source of statusMatches) {
    const key = source.category || "other"
    categoryCounts[key] = (categoryCounts[key] || 0) + 1
  }
  const categoryOrder = Object.keys(CATEGORY_CONFIG)
  const allCategories = [
    ...categoryOrder,
    ...Array.from(new Set(sources.map((s) => s.category || "other"))).filter(
      (key) => !categoryOrder.includes(key)
    )
  ].filter((key) => sources.some((s) => (s.category || "other") === key))
  const categoryMeta = (key: string) =>
    CATEGORY_CONFIG[key] || { label: key.replaceAll("_", " "), icon: Database }

  const grouped = visible.reduce<Record<string, Source[]>>((acc, source) => {
    const key = source.category || "other"
    ;(acc[key] ||= []).push(source)
    return acc
  }, {})
  const orderedCategories = allCategories.filter((key) => grouped[key]?.length)
  const filtered = Boolean(needle) || status !== "all" || category !== "all"

  const renderSource = (source: Source) => {
    const IconComponent = ICON_MAP[source.icon] || Database
    const busy = toggling.has(source.id)
    const check = checks?.rows.get(source.id)
    const label = checks && checkLabel(check, checks.enforce)
    const name = (
      <>
        <SourceLogo id={source.id} fallback={IconComponent} />
        <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{source.name}</span>
      </>
    )
    return (
      <li key={source.id} className="source-row">
        <details>
          <summary className="source-name">
            {name}
            <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            {check && (
              <span className="ml-auto text-right text-xs text-muted-foreground">
                {label}{check.manual_override && " · Manual"}
              </span>
            )}
          </summary>
          <div className="space-y-1 pb-3 text-xs text-muted-foreground break-words">
            {source.description && <p>{source.description}</p>}
            {source.strategy === "registry" && <p>Web search, not a direct API.</p>}
            {checks && !check && <p>{label}</p>}
            {check?.last_probe_at && <p>
              Last check: {checkTime(check.last_probe_at)} · {check.last_probe_at === check.last_outage_at
                ? "Outage — inconclusive" : `${check.last_yield} search hits`}
            </p>}
            {check?.last_ok_at && <p>Last hit: {checkTime(check.last_ok_at)}</p>}
            {check?.state === "auto_disabled" && <p>
              Repeated empty searches. {checks?.enforce ? "Skipped during registry collection." : "Automatic skipping is off."}
            </p>}
            {check?.manual_override && <p>Manual override prevents automatic skipping.</p>}
            {canManage && check && (check.manual_override || check.state !== "healthy") && (
              <Button variant="outline" size="sm" disabled={busy || bulkBusy || health.isFetching}
                onClick={() => void resetCheck(source)}>Reset checks</Button>
            )}
          </div>
        </details>
        <Switch
          id={`source-${source.id}`}
          aria-label={`${source.name} data source`}
          aria-busy={busy || undefined}
          disabled={!canManage || busy || bulkBusy || query.isFetching}
          checked={source.enabled}
          onCheckedChange={async (checked) => {
            if (checked && !await confirm({
              title: `Enable ${source.name} for all workspaces?`,
              description: "Future jobs may send queries to external services. Enabling a registry source overrides automatic skipping.",
              confirmLabel: "Enable source"
            })) return
            void handleToggle(source.id, checked)
          }}
        />
      </li>
    )
  }
  const showControls = query.isSuccess && sources.length > 0
  const compactGroups = !filtered && sources.length > 12 && orderedCategories.length > 1

  return (
    <div className="workbench-page sources-page">
      <PageHeader
        title="Data sources"
        actions={
          showControls && (!canManage ? (
            <span className="text-xs text-muted-foreground">Read only · Global admins can edit</span>
          ) : disabledSources.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={!canEnableAll}
              onClick={() => setConfirmAll(true)}
            >
              Enable {filtered ? "matching" : "all"}
            </Button>
          ))
        }
      />
      {showControls && (
        <div className="workbench-toolbar sources-toolbar">
          <div className="workbench-search">
            <Search aria-hidden="true" />
            <Input
              type="search"
              aria-label="Search data sources"
              placeholder="Search sources"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <NativeSelect
            aria-label="Filter source status"
            value={status}
            onChange={event => setStatus(event.target.value)}
          >
            <option value="all">All</option>
            <option value="enabled">Enabled</option>
            <option value="disabled">Disabled</option>
            <option value="review" disabled={!checks}>Needs review</option>
            <option value="unchecked" disabled={!checks}>Not checked</option>
            <option value="manual" disabled={!checks}>Manual override</option>
          </NativeSelect>
          {allCategories.length > 1 && (
            <NativeSelect
              className="flex-1 max-w-60"
              aria-label="Filter by category"
              value={category}
              onChange={event => setCategory(event.target.value)}
            >
              <option value="all">All categories</option>
              {allCategories.map(key => {
                const count = categoryCounts[key] || 0
                return (
                  <option key={key} value={key} disabled={!count && category !== key}>
                    {categoryMeta(key).label} ({count})
                  </option>
                )
              })}
            </NativeSelect>
          )}
          <span role="status" className="sr-only">
            {visible.length} shown · {activeCount} of {sources.length} enabled
          </span>
        </div>
      )}
      <div className="sources-scroll">
        {showControls && (
          <SectionDisclosure label={
            <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <Activity className="size-4" aria-hidden="true" />
              {checks ? `Search checks ${checks.scheduled ? "on" : "off"} · ${reviewed} checked · ${flagged} flagged`
                : health.isError ? "Search checks unavailable" : "Loading search checks…"}
            </span>
          }>
            <div className="space-y-2 pb-3 text-xs text-muted-foreground break-words">
              <p>Switches apply to all workspaces. Enabled sources are eligible, not guaranteed to run.</p>
              {checks && <>
                <p>Scheduled checks send sample queries to search services, including for disabled registry sources. Hits are search results, not verified leads.</p>
                <p>Automatic skipping: {checks.enforce ? "on" : "off"}. {checks.scheduled ? "" :
                  "To schedule checks, set SOURCE_HEALTH_ENABLED=1 on the server."}</p>
              </>}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" disabled={health.isFetching}
                  onClick={() => void health.refetch()}>Reload status</Button>
                {checks && <Button variant="outline" size="sm" disabled={health.isFetching || bulkBusy || toggling.size > 0}
                  onClick={exportReport}>Download report</Button>}
              </div>
            </div>
          </SectionDisclosure>
        )}
        {query.isPending ? (
          <ViewState kind="loading" title="Loading data sources…" />
        ) : query.isError ? (
          <ErrorState error={query.error} retry={() => void query.refetch()} />
        ) : !visible.length ? (
          sources.length === 0 ? (
            <ViewState
              title="No sources yet"
              action={
                <Button variant="outline" onClick={() => navigate("/settings")}>
                  Provider settings
                </Button>
              }
            />
          ) : (
            <ViewState
              title="No matching sources"
              action={
                <Button
                  variant="outline"
                  onClick={() => {
                    setSearch("")
                    setStatus("all")
                    setCategory("all")
                  }}
                >
                  Clear filters
                </Button>
              }
            />
          )
        ) : category !== "all" ? (
          <ul>{visible.map(renderSource)}</ul>
        ) : (
          orderedCategories.map((key, index) => {
            const meta = categoryMeta(key)
            const items = grouped[key]
            const on = items.filter(s => s.enabled).length
            const title = (
              <>
                <meta.icon className="size-4 shrink-0" aria-hidden="true" />
                <span>{meta.label}</span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {on}<span aria-hidden="true">/</span><span className="sr-only"> of </span>{items.length}<span className="sr-only"> enabled</span>
                </span>
              </>
            )
            return compactGroups ? (
              <SectionDisclosure key={key} label={title} open={index === 0}>
                <ul>{items.map(renderSource)}</ul>
              </SectionDisclosure>
            ) : (
              <section key={key} className="mb-5" aria-label={meta.label}>
                <h2 className="flex items-center gap-2 py-3 text-sm font-medium text-muted-foreground">{title}</h2>
                <ul>{items.map(renderSource)}</ul>
              </section>
            )
          })
        )}
      </div>
      <Dialog
        open={confirmAll}
        onOpenChange={(open) => {
          if (!bulkBusy) setConfirmAll(open)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {bulkBusy ? "Enabling sources…" : `Enable ${disabledSources.length} matching sources?`}
            </DialogTitle>
            <DialogDescription>
              Applies to all workspaces. Future jobs may send queries to external services. Enabling registry sources overrides automatic skipping.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={bulkBusy}
              onClick={() => setConfirmAll(false)}
            >
              Cancel
            </Button>
            <Button disabled={!canEnableAll} onClick={() => void enableAll()}>
              {bulkBusy ? <Loader2 className="animate-spin" /> : null}Enable
              sources
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
