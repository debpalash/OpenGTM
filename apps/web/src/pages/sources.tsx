import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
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
import { Switch } from "@/components/ui/switch"
import { SourceLogo } from "@/components/source-logo"
import {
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

export default function SourcesPage() {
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
  const navigate = useNavigate()
  const [search, setSearch] = useState("")
  const [status, setStatus] = useState("all")
  const [category, setCategory] = useState("all")
  const [toggling, setToggling] = useState<Set<string>>(new Set())
  const [confirmAll, setConfirmAll] = useState(false)
  const [bulkBusy, setBulkBusy] = useState(false)
  async function handleToggle(
    sourceId: string,
    enabled: boolean,
    quiet = false
  ) {
    setToggling((previous) => new Set(previous).add(sourceId))
    try {
      const response = await fetch(
        `${API_BASE}/api/settings/sources/${sourceId}?enabled=${enabled}`,
        { method: "PUT" }
      )
      if (!response.ok)
        throw new Error(
          `Could not ${enabled ? "enable" : "disable"} this source (${response.status}).`
        )
      client.setQueryData<Source[]>(
        ["source-settings", workspace],
        (previous) =>
          previous?.map((source) =>
            source.id === sourceId ? { ...source, enabled } : source
          )
      )
      if (!quiet)
        toast.success(
          `${sources.find((source) => source.id === sourceId)?.name || sourceId} ${enabled ? "enabled" : "disabled"}`
        )
      return true
    } catch (cause) {
      if (!quiet)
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
      (status === "all" || source.enabled === (status === "enabled")) &&
      (!needle ||
        `${source.name} ${source.description}`.toLowerCase().includes(needle))
  )
  const visible = statusMatches.filter(
    (source) => category === "all" || (source.category || "other") === category
  )
  async function enableAll() {
    setBulkBusy(true)
    let succeeded = 0
    const disabled = visible.filter((source) => !source.enabled)
    for (const source of disabled)
      if (await handleToggle(source.id, true, true)) succeeded++
    setBulkBusy(false)
    setConfirmAll(false)
    toast[succeeded === disabled.length ? "success" : "error"](
      `${succeeded} of ${disabled.length} sources enabled${succeeded < disabled.length ? ". Review the remaining disabled sources and retry." : "."}`
    )
  }
  const activeCount = sources.filter((s) => s.enabled).length

  // Category chips count what the search and status filters leave, so a chip never promises hidden items.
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

  const renderTile = (source: Source) => {
    const IconComponent = ICON_MAP[source.icon] || Database
    const busy = toggling.has(source.id)
    return (
      <li key={source.id} className="sources-tile" data-enabled={source.enabled || undefined}>
        <label htmlFor={`source-${source.id}`} className="sources-tile-hit">
          <SourceLogo id={source.id} fallback={IconComponent} />
          <span className="sources-tile-text">
            <span className="sources-tile-name">{source.name}</span>
            <span className="sources-tile-desc" title={source.description}>
              {source.description}
            </span>
          </span>
        </label>
        <Switch
          id={`source-${source.id}`}
          aria-label={`${source.name} data source`}
          aria-busy={busy || undefined}
          disabled={busy || bulkBusy}
          checked={source.enabled}
          onCheckedChange={(checked) => void handleToggle(source.id, checked)}
          className="shrink-0"
        />
      </li>
    )
  }

  return (
    <div className="workbench-page sources-page">
      <PageHeader
        title="Data sources"
        actions={
          <Button
            variant="outline"
            size="sm"
            disabled={
              query.isPending ||
              !visible.some((source) => !source.enabled) ||
              bulkBusy
            }
            onClick={() => setConfirmAll(true)}
          >
            Enable {filtered ? "matching" : "all"}
          </Button>
        }
      />
      <div className="sources-filters">
        <div className="workbench-toolbar sources-toolbar">
          <div className="workbench-search">
            <Search aria-hidden="true" />
            <Input
              type="search"
              aria-label="Search data sources"
              placeholder="Search data sources…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <ToggleGroup
            aria-label="Filter source status"
            value={[status]}
            onValueChange={(value) => {
              const next = value[0]
              if (next) setStatus(next)
            }}
            variant="outline"
            size="sm"
          >
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="enabled">Enabled</ToggleGroupItem>
            <ToggleGroupItem value="disabled">Disabled</ToggleGroupItem>
          </ToggleGroup>
          <span role="status" className="sources-count">
            {query.data
              ? `${visible.length} shown · ${activeCount}/${sources.length} on`
              : "Loading…"}
          </span>
        </div>
        {allCategories.length > 1 ? (
          <div className="sources-chips" role="toolbar" aria-label="Filter by category">
            <button
              type="button"
              className="sources-chip"
              aria-pressed={category === "all"}
              onClick={() => setCategory("all")}
            >
              All <span className="sources-chip-count">{statusMatches.length}</span>
            </button>
            {allCategories.map((key) => {
              const meta = categoryMeta(key)
              const count = categoryCounts[key] || 0
              return (
                <button
                  key={key}
                  type="button"
                  className="sources-chip"
                  aria-pressed={category === key}
                  disabled={!count && category !== key}
                  onClick={() => setCategory(category === key ? "all" : key)}
                >
                  <meta.icon aria-hidden="true" />
                  {meta.label}
                  <span className="sources-chip-count">{count}</span>
                </button>
              )
            })}
          </div>
        ) : null}
      </div>
      <div className="sources-scroll">
        {query.isPending ? (
          <ViewState kind="loading" title="Loading data sources…" />
        ) : query.isError ? (
          <ErrorState error={query.error} retry={() => void query.refetch()} />
        ) : !visible.length ? (
          sources.length === 0 ? (
            <ViewState
              title="No data sources yet"
              description="Connect a provider in Settings."
              action={
                <Button variant="outline" onClick={() => navigate("/settings")}>
                  Open settings
                </Button>
              }
            />
          ) : (
            <ViewState
              title="No matching sources"
              description="Try another name or clear the filters."
              action={
                <Button
                  variant="outline"
                  onClick={() => {
                    setSearch("")
                    setStatus("all")
                    setCategory("all")
                  }}
                >
                  Clear search and filters
                </Button>
              }
            />
          )
        ) : category !== "all" ? (
          <ul className="sources-grid">{visible.map(renderTile)}</ul>
        ) : (
          orderedCategories.map((key) => {
            const meta = categoryMeta(key)
            const items = grouped[key]
            const on = items.filter((s) => s.enabled).length
            return (
              <section key={key} className="sources-group" aria-label={meta.label}>
                <h2 className="sources-group-head">
                  <meta.icon aria-hidden="true" />
                  <span>{meta.label}</span>
                  <span className="sources-group-count" aria-label={`${on} of ${items.length} enabled`}>
                    {on}/{items.length}
                  </span>
                </h2>
                <ul className="sources-grid">{items.map(renderTile)}</ul>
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
              Enable {visible.filter((source) => !source.enabled).length}{" "}
              matching sources?
            </DialogTitle>
            <DialogDescription>
              These sources become available to future discovery and enrichment
              jobs. Credentials and provider limits still apply.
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
            <Button disabled={bulkBusy} onClick={() => void enableAll()}>
              {bulkBusy ? <Loader2 className="animate-spin" /> : null}Enable
              sources
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
