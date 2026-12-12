/**
 * Template Gallery — curated, importable workbook recipes.
 *
 * Cards come from GET /api/templates/gallery; "Use template" instantiates the
 * recipe (POST /api/templates/gallery/{slug}/instantiate) in the active
 * workspace and navigates to the new workbook.
 */

import { useMemo, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import { SectionDisclosure } from "@/components/section-disclosure"
import { ErrorState } from "@/components/states"
import { fetchRecipeGallery, instantiateRecipe } from "@/lib/recipe-gallery"
import { workbookKeys } from "@/lib/workbook-hooks"
import { toast } from "@/lib/notify"
import {
  Banknote, Briefcase, Building2, Combine, Cpu, Crown,
  LayoutTemplate, Loader2, Map, NotebookPen, Paintbrush, PenLine, Radar,
  RefreshCw, Rocket, Search, ShieldCheck, ShoppingBag, Star,
  Swords, UploadCloud, Webhook, type LucideIcon,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { NativeSelect } from "@/components/ui/native-select"

// Icon hints shipped in recipe YAML → lucide components.
const RECIPE_ICONS: Record<string, LucideIcon> = {
  rocket: Rocket,
  "shopping-bag": ShoppingBag,
  "building-2": Building2,
  star: Star,
  "shield-check": ShieldCheck,
  paintbrush: Paintbrush,
  combine: Combine,
  "refresh-cw": RefreshCw,
  "pen-line": PenLine,
  crown: Crown,
  "upload-cloud": UploadCloud,
  webhook: Webhook,
  swords: Swords,
  cpu: Cpu,
  map: Map,
  "notebook-pen": NotebookPen,
  radar: Radar,
  banknote: Banknote,
  briefcase: Briefcase,
}

// Column-mix chips shown on each card.
const TYPE_LABELS: Record<string, string> = {
  source: "source",
  waterfall: "waterfall",
  enrichment: "enrichment",
  ai_formula: "AI",
  research: "research",
  formula: "formula",
  output: "push",
}

export default function TemplatesPage() {
  const navigate = useNavigate()
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ["recipe-gallery"],
    queryFn: ({ signal }) => fetchRecipeGallery(signal),
  })
  const { data: gallery, isPending: loading } = query
  const [category, setCategory] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const busy = useRef(false)
  const create = useMutation({
    mutationFn: instantiateRecipe,
    retry: false,
    networkMode: "always",
    onSuccess: () => client.invalidateQueries({ queryKey: workbookKeys.list() }),
    onSettled: () => { busy.current = false },
  })

  const recipes = useMemo(() => {
    let list = gallery?.recipes || []
    if (category) list = list.filter(r => r.category === category)
    const q = search.trim().toLowerCase()
    if (q) {
      list = list.filter(r =>
        r.name.toLowerCase().includes(q) || r.description.toLowerCase().includes(q)
      )
    }
    return list
  }, [gallery, category, search])

  const createWorkbook = (slug: string) => {
    if (busy.current) return
    busy.current = true
    create.mutate(slug, {
      onSuccess: id => {
        toast.success("Workbook created from template")
        navigate(`/workbooks/${encodeURIComponent(id)}`)
      },
    })
  }

  const categories = gallery?.categories || {}

  return (
    <div className="workbench-page">
      <h1 tabIndex={-1} data-page-title className="sr-only">Templates</h1>
      <div className="workbench-toolbar !py-3">
        <div className="workbench-search !min-w-28">
          <Search aria-hidden="true" />
          <Input type="search" aria-label="Search templates" placeholder="Search" value={search} onChange={event => setSearch(event.target.value)} />
        </div>
        <NativeSelect aria-label="Template category" value={category ?? ""} className="max-w-[48%]"
          disabled={!gallery} onChange={event => setCategory(event.target.value || null)}>
          <option value="">All categories</option>
          {Object.entries(categories).map(([key, cat]) => <option key={key} value={key}>{cat.label}</option>)}
        </NativeSelect>
      </div>

      {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      {create.isError && <p role="alert" className="px-4 py-3 text-sm text-destructive">{create.error.message}</p>}
      {loading && <div role="status" aria-label="Loading templates" className="space-y-3 p-4 motion-safe:animate-pulse">
        {[1, 2, 3].map(i => <div className="h-8 w-full rounded-md bg-muted" key={i} />)}
      </div>}

      {/* Empty search result */}
      {gallery && !query.isError && recipes.length === 0 && (
        <div role="status" className="rounded-xl border-2 border-dashed bg-card/50 p-8 text-center">
          <LayoutTemplate className="size-12 mx-auto text-muted-foreground/50 mb-4" />
          <h2 className="text-lg font-medium mb-1">{gallery.recipes.length ? "No templates match" : "No templates available"}</h2>
          {gallery.recipes.length > 0 && (
            <button className="text-sm underline" onClick={() => { setCategory(null); setSearch("") }}>Clear filters</button>
          )}
        </div>
      )}

      {/* Recipe Grid */}
      {!loading && recipes.length > 0 && (
        <div role="region" aria-label="Templates" className="divide-y divide-border px-[var(--gtm-content-inset)]">
          {recipes.map(r => {
            const Icon = RECIPE_ICONS[r.icon] || LayoutTemplate
            const catColor = categories[r.category]?.color || "text-muted-foreground"
            return (
              <SectionDisclosure key={r.slug} label={<><Icon aria-hidden="true" className={`size-4 shrink-0 ${catColor}`} /><span className="break-words">{r.name}</span></>}>
                <p className="mb-3 text-sm text-muted-foreground">{r.description}</p>
                {/* Column mix */}
                <div className="flex items-center gap-1 flex-wrap mb-4">
                  <span className="text-xs text-muted-foreground mr-1">
                    {r.columns_count} columns
                  </span>
                  {Object.entries(r.column_types)
                    .filter(([t]) => t !== "lead_field")
                    .map(([t, n]) => (
                      <Badge key={t} variant="secondary" className="text-xs px-1.5 py-0">
                        {n}× {TYPE_LABELS[t] || t}
                      </Badge>
                    ))}
                </div>

                <button
                  onClick={() => createWorkbook(r.slug)}
                  disabled={create.isPending}
                  aria-busy={create.isPending && create.variables === r.slug}
                  aria-label={`Use template ${r.name}`}
                  className="inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50 transition-colors"
                >
                  {create.isPending && create.variables === r.slug ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" />
                      Creating…
                    </>
                  ) : (
                    "Use template"
                  )}
                </button>
              </SectionDisclosure>
            )
          })}
        </div>
      )}
    </div>
  )
}
