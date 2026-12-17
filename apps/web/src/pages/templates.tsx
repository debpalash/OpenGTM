/**
 * Template Gallery — curated, importable workbook recipes.
 *
 * Cards come from GET /api/templates/gallery; "Use template" instantiates the
 * recipe (POST /api/templates/gallery/{slug}/instantiate) in the active
 * workspace and navigates to the new workbook.
 */

import { useMemo, useRef, useState } from "react"
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { PageContent, PageHeader, ViewState } from "@/design-system/patterns/workbench"
import { ErrorState, Loading } from "@/components/states"
import { useAuth } from "@/lib/auth-context"
import { copyText } from "@/lib/insecure-context"
import { fetchRecipeDetail, fetchRecipeGallery, instantiateRecipe, type RecipeColumn } from "@/lib/recipe-gallery"
import { publicPlaybookUrl, recipeReviewPath, requestedRecipe } from "@/lib/recipe-links"
import { recordAPI } from "@/lib/records"
import { workbookKeys } from "@/lib/workbook-hooks"
import { toast } from "@/lib/notify"
import {
  Banknote, Briefcase, Building2, Combine, Cpu, Crown,
  LayoutTemplate, Link2, Loader2, Map, NotebookPen, Paintbrush, PenLine, Radar,
  RefreshCw, Rocket, Search, ShieldCheck, ShoppingBag, Star,
  Swords, UploadCloud, Webhook, type LucideIcon,
} from "lucide-react"
import "@/components/workbooks/workbooks.css"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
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

const TYPE_LABELS: Record<string, string> = {
  lead_field: "input",
  source: "source",
  waterfall: "waterfall",
  enrichment: "enrichment",
  ai_formula: "AI",
  ai: "AI",
  research: "research",
  formula: "formula",
  output: "push",
}

function CopyPlaybook({ slug, compact = false, name = "" }: { slug: string; compact?: boolean; name?: string }) {
  const [manual, setManual] = useState(false)
  const url = publicPlaybookUrl(slug)
  if (!url) return null
  return <>
    <Button variant="ghost" size={compact ? "icon" : undefined} className={compact ? undefined : "min-h-10"}
      aria-label={compact ? `Copy public link ${name}`.trim() : undefined} title="Copy public link" onClick={async () => {
      const copied = await copyText(url)
      setManual(!copied)
      if (copied) toast.success("Link copied")
    }}>
      <Link2 aria-hidden="true" />{!compact && " Copy public link"}
    </Button>
    {manual && <label className="grid min-w-0 basis-full gap-1 text-sm">
      <span role="status">Clipboard unavailable. Copy manually:</span>
      <Input type="url" readOnly autoFocus value={url} onFocus={event => event.currentTarget.select()} />
    </label>}
  </>
}

function Workflow({ columns }: { columns: RecipeColumn[] }) {
  return <>
    <h3 className="mb-1 text-sm font-medium">Columns ({columns.length})</h3>
    <ol aria-label="Workbook columns" className="grid gap-3">
      {columns.map(column => (
        <li key={column.id} className="flex gap-3">
          <div className="min-w-0 flex-1 space-y-0.5 wrap-anywhere text-sm text-muted-foreground">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-medium text-foreground">{column.name}</span>
              <Badge variant="secondary">{TYPE_LABELS[column.type] ?? column.type}</Badge>
              {column.lead_field && <code>{column.lead_field}</code>}
            </div>
            {column.icp?.description && <p>{column.icp.description}</p>}
            {column.target_rows != null && <p>Target: {column.target_rows} rows</p>}
            {column.channels?.explicit_sources?.length ? <p>Sources: {column.channels.explicit_sources.join(", ")}</p> : null}
            {column.provider && <p>{column.provider}</p>}
            {column.waterfall && <p>{column.waterfall.join(" → ")}</p>}
            {column.target_field && <p>→ <code>{column.target_field}</code>{column.verify && " · Verify"}</p>}
            {column.condition && <p>If <code>{column.condition}</code></p>}
            {column.formula && <code>{column.formula}</code>}
            {column.max_steps != null && <p>Max {column.max_steps} steps</p>}
            {column.prompt && <details>
              <summary className="cursor-pointer py-1 font-medium text-foreground">View prompt</summary>
              <p className="whitespace-pre-wrap">{column.prompt}</p>
            </details>}
            {column.destination && <p>Destination: {column.destination}</p>}
          </div>
        </li>
      ))}
    </ol>
  </>
}

export default function TemplatesPage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const reviewing = params.has("recipe")
  const requested = requestedRecipe(params)
  const searchInput = useRef<HTMLInputElement>(null)
  const reviewTrigger = useRef<HTMLAnchorElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const { activeWorkspaceId } = useAuth()
  const access = useQuery({
    queryKey: ["record-access", activeWorkspaceId],
    queryFn: ({ signal }) => recordAPI<{ can_write: boolean }>("records/access", undefined, "GET", signal),
  })
  const canCreate = access.isSuccess && access.data?.can_write === true
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ["recipe-gallery"],
    queryFn: ({ signal }) => fetchRecipeGallery(signal),
  })
  const { data: gallery, isPending: loading } = query
  // Only resolve an exact match in this installation's catalog. A link never
  // supplies an API path, and the unfiltered gallery needs no detail requests.
  const selected = requested && query.isSuccess ? gallery?.recipes.find(r => r.slug === requested) : undefined
  const workflow = useQuery({
    queryKey: ["recipe-gallery", selected?.slug],
    queryFn: selected ? ({ signal }) => fetchRecipeDetail(selected.slug, signal) : skipToken,
    retry: false,
  })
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
    if (!canCreate || busy.current) return
    busy.current = true
    create.mutate(slug, {
      onSuccess: id => {
        toast.success("Workbook created")
        navigate(`/workbooks/${encodeURIComponent(id)}`)
      },
    })
  }

  const categories = gallery?.categories || {}
  const accessNote = !canCreate && (
    <div role="status" className="text-sm text-muted-foreground">
      {access.isPending ? "Checking workbook permissions…" : access.isError ? <>
        Could not check workbook permissions. <button className="underline" onClick={() => void access.refetch()}>Try again</button>
      </> : "View only · Request access from admin"}
    </div>
  )
  const createButton = (recipe: { slug: string; name: string }, label = "Use template", text = label) => {
    const creating = create.isPending && create.variables === recipe.slug
    return <Button
      onClick={() => createWorkbook(recipe.slug)}
      disabled={!canCreate || create.isPending}
      aria-busy={creating}
      aria-label={`${label} ${recipe.name}`}
    >
      {creating ? <><Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> Creating…</> : text}
    </Button>
  }
  const galleryError = query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  const creationError = create.isError && <p role="alert" className="text-sm text-destructive">{create.error.message}</p>

  return (
    <div className="workbench-page">
      <PageHeader title="Templates" />
      <div className="workbench-toolbar">
        <div className="workbench-search !min-w-28">
          <Search aria-hidden="true" />
          <Input ref={searchInput} type="search" aria-label="Search templates" placeholder="Search" value={search} onChange={event => setSearch(event.target.value)} />
        </div>
        <NativeSelect aria-label="Template category" value={category ?? ""} className="max-w-[48%]"
          disabled={!gallery} onChange={event => setCategory(event.target.value || null)}>
          <option value="">All categories</option>
          {Object.entries(categories).map(([key, cat]) => <option key={key} value={key}>{cat.label}</option>)}
        </NativeSelect>
      </div>
      <PageContent width="full">
      {!reviewing && galleryError}
      {!reviewing && (creationError || accessNote) && <div className="grid gap-1">{creationError}{accessNote}</div>}
      {loading && <div role="status" aria-label="Loading templates" className="space-y-3 motion-safe:animate-pulse">
        {[1, 2, 3].map(i => <div className="h-8 w-full rounded-md bg-muted" key={i} />)}
      </div>}

      {gallery && !query.isError && recipes.length === 0 && (
        <ViewState title={gallery.recipes.length ? "No templates match" : "No templates available"}
          action={gallery.recipes.length > 0 ? <Button onClick={() => { setCategory(null); setSearch("") }}>Clear filters</Button> : undefined} />
      )}

      {!loading && recipes.length > 0 && (
        <section aria-label="Templates"><ul className="workbench-list">
          {recipes.map(r => {
            const Icon = RECIPE_ICONS[r.icon] || LayoutTemplate
            const mix = Object.entries(r.column_types).filter(([t]) => t !== "lead_field")
              .map(([t, n]) => `${n}× ${TYPE_LABELS[t] || t}`).join(", ")
            return (
              <li key={r.slug} className="workbench-row gtm-template-row">
                <span className="workbench-row-icon" aria-hidden="true"><Icon /></span>
                <div className="workbench-row-body">
                  <span className="workbench-row-title">{r.name}</span>
                  <div className="gtm-template-detail">{r.description}</div>
                  <div className="workbench-row-detail">{r.columns_count} columns{mix && ` · ${mix}`}</div>
                </div>
                <div className="workbench-row-trailing">
                  <Link to={recipeReviewPath(r.slug)} aria-haspopup="dialog" aria-label={`Review workflow ${r.name}`}
                    className={buttonVariants({ variant: "ghost" })}
                    onClick={event => { reviewTrigger.current = event.currentTarget }}>
                    Review
                  </Link>
                  <CopyPlaybook slug={r.slug} compact name={r.name} />
                  {createButton(r, "Use template", "Use")}
                </div>
              </li>
            )
          })}
        </ul></section>
      )}
      </PageContent>

      <Dialog open={reviewing} onOpenChange={open => { if (!open) navigate("/templates", { replace: true }) }}>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl"
          initialFocus={heading}
          finalFocus={() => reviewTrigger.current?.isConnected ? reviewTrigger.current : searchInput.current}
        >
          <DialogHeader className="pr-6">
            <DialogTitle ref={heading} tabIndex={-1} className="wrap-anywhere leading-snug outline-none">
              {selected?.name ?? "Review template"}
            </DialogTitle>
            <DialogDescription>No automatic runs or sends.</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto overscroll-contain px-1">
            {loading ? <Loading label="Loading templates…" /> : galleryError || (!selected ? (
              <p role="alert">{requested
                ? "This template isn’t included in your version of OpenGTM. Check for updates or choose another template."
                : "This template link is invalid. Choose a template from the gallery instead."}</p>
            ) : <>
              <div className="mb-2 flex flex-wrap items-center gap-x-2">
                <CopyPlaybook key={selected.slug} slug={selected.slug} />
              </div>
              {workflow.isPending ? <Loading label="Loading workflow…" /> : workflow.isError ? (
                <ErrorState error={workflow.error} onRetry={() => void workflow.refetch()} />
              ) : <Workflow columns={workflow.data} />}
            </>)}
          </div>
          <div className="space-y-2 border-t pt-3">
            {selected && accessNote}
            {selected && create.variables === selected.slug && creationError}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <DialogClose render={<Button className="min-h-10" variant="outline" />}>Back to gallery</DialogClose>
              {selected && workflow.isSuccess && createButton(selected, "Create workbook")}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
