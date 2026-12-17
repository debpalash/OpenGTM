import { useEffect, useRef, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { LayoutTemplate, MoreHorizontal, Search, SlidersHorizontal, Table2, Trash2 } from "lucide-react"
import { toast } from "@/lib/notify"
import { Button, Input, AlertDialog } from "@/design-system/primitives"
import { quickLookProps, sourceFromElement, useQuickLook } from "@/components/quick-look/quick-look"
import { useWorkbooks, useDeleteWorkbook } from "@/lib/workbook-hooks"
import type { Workbook } from "@/lib/workbook-api"
import { CreateWorkbookDialog } from "@/components/workbooks/create-workbook-dialog"
import { TemplateGallery } from "@/components/workbooks/template-gallery"
import "@/components/workbooks/workbooks.css"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { NativeSelect } from "@/components/ui/native-select"
import { Button as UiButton } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { PageContent, PageHeader, StatusBadge, ViewState } from "@/design-system/patterns/workbench"

const PAGE_SIZE = 50

export default function WorkbooksPage() {
  const query = useWorkbooks()
  const quickLook = useQuickLook()
  const remove = useDeleteWorkbook()
  const [params, setParams] = useSearchParams()
  const [showTemplates, setShowTemplates] = useState(false)
  const [deleting, setDeleting] = useState<Workbook | null>(null)
  const [deleteError, setDeleteError] = useState("")
  const deletingRef = useRef(false)
  const deleteTrigger = useRef<HTMLElement | null>(null)
  const menuTriggers = useRef(new Map<string, HTMLElement>())
  const search = params.get("q") ?? ""
  // The field keeps its own text: the URL updates asynchronously, and binding
  // the input to it reset the field between fast keystrokes (dropping
  // characters). Adopt URL changes only when they come from elsewhere
  // (Back, Clear filters), not from this field's own writes.
  const [searchDraft, setSearchDraft] = useState(search)
  // Values this field wrote that the URL has not echoed yet, oldest first.
  // URL renders can lag (router transitions, including a navigation that was
  // still settling when typing began): an echo of our own write is consumed;
  // any other value while writes are pending is stale and ignored. With
  // nothing pending, a URL change is external (Back, Clear filters). Entries
  // expire so a lost echo can never block external changes for long.
  const pendingSearchWrites = useRef<{ value: string; at: number }[]>([])
  useEffect(() => {
    const now = Date.now()
    const pending = pendingSearchWrites.current.filter(entry => now - entry.at < 1500)
    const own = pending.findIndex(entry => entry.value === search)
    if (own >= 0) {
      pendingSearchWrites.current = pending.slice(own + 1)
      return
    }
    pendingSearchWrites.current = pending
    if (pending.length === 0) setSearchDraft(search)
  }, [search])
  const status = params.get("status") ?? "all"
  const sort = params.get("sort") ?? "updated"
  const all = query.data?.workbooks ?? []
  const filtered = all.filter(workbook => (status === "all" || workbook.status === status) && workbook.name.toLowerCase().includes(search.toLowerCase()))
    .sort((left, right) => sort === "name" ? left.name.localeCompare(right.name) : (Date.parse(right.updated_at) || 0) - (Date.parse(left.updated_at) || 0))
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const page = Math.min(pages, Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1))
  const visible = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  function setFilter(key: string, value: string) {
    // React Router's search-param callbacks do not queue like React state.
    // Read the current URL so rapid filter edits cannot restore stale values.
    const next = new URLSearchParams(window.location.search)
    if (value) next.set(key, value); else next.delete(key)
    if (key !== "page") next.delete("page")
    setParams(next, { replace: true })
  }

  async function deleteSelectedWorkbook() {
    if (!deleting || deletingRef.current) return
    deletingRef.current = true
    setDeleteError("")
    try {
      await remove.mutateAsync(deleting.id)
      setDeleting(null)
      toast.success("Workbook deleted")
    } catch (error) { setDeleteError(error instanceof Error ? error.message : "Could not delete workbook. Try again.") }
    finally { deletingRef.current = false }
  }

  const filtering = all.length > 0 || !!searchDraft || status !== "all"
  return <div className="gtm-workbook-list workbench-page">
    <PageHeader title="Workbooks" actions={<>
      <Button variant="ghost" aria-label={showTemplates ? "Hide templates" : "Browse templates"} title="Templates"
        aria-expanded={showTemplates} aria-controls="workbook-templates" onClick={() => setShowTemplates(!showTemplates)}>
        <LayoutTemplate aria-hidden="true" className="size-4" />
        <span className="gtm-workbook-action-label">Templates</span>
      </Button>
      <CreateWorkbookDialog />
    </>} />
    {filtering && <div className="workbench-toolbar">
      <div className="workbench-search">
        <Search aria-hidden="true" />
        <Input aria-label="Search workbooks" value={searchDraft} onChange={event => {
          const value = event.target.value
          setSearchDraft(value)
          if (value !== search) pendingSearchWrites.current.push({ value, at: Date.now() })
          setFilter("q", value)
        }} placeholder="Search" />
      </div>
      <Popover>
        <PopoverTrigger render={<Button variant="ghost" title="Filter and sort" aria-label="Filter and sort workbooks" />}>
          <SlidersHorizontal aria-hidden="true" className="size-4" />
          {status !== "all" && <span>{status.replaceAll("_", " ")}</span>}
        </PopoverTrigger>
        <PopoverContent align="start" aria-label="Workbook options">
          <label className="grid gap-1 text-xs">Status
            <NativeSelect value={status} onChange={event => setFilter("status", event.target.value)}>
              <option value="all">All statuses</option>
              {["draft", "running", "paused", "failed", "completed_with_errors", "complete"].map(value =>
                <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
            </NativeSelect>
          </label>
          <label className="grid gap-1 text-xs">Sort
            <NativeSelect value={sort} onChange={event => setFilter("sort", event.target.value)}>
              <option value="updated">Recently updated</option>
              <option value="name">Name</option>
            </NativeSelect>
          </label>
        </PopoverContent>
      </Popover>
    </div>}
    <PageContent width="full">
    {showTemplates && <div id="workbook-templates"><TemplateGallery /></div>}
    {query.isPending && <ViewState kind="loading" title="Loading workbooks…" />}
    {query.isError && <ViewState kind="error" title="Could not load workbooks" description={query.error.message}
      action={<Button onClick={() => void query.refetch()} loading={query.isFetching}>Retry workbooks</Button>} />}
    {!query.isPending && !query.isError && <>
      {all.length > 0 && <p className="sr-only" role="status">{filtered.length} {filtered.length === 1 ? "workbook" : "workbooks"}{filtered.length !== all.length ? ` of ${all.length}` : ""}</p>}
      {!filtered.length ? <ViewState title={all.length ? "No matching workbooks" : "No workbooks yet"}
        action={all.length > 0 ? <Button onClick={() => setParams({})}>Clear filters</Button> : undefined} />
      : <ul className="workbench-list" aria-label="Workbooks">{visible.map(workbook => {
        const href = `/workbooks/${encodeURIComponent(workbook.id)}`
        const updated = Date.parse(workbook.updated_at)
        const payload = {
          kind: "Workbook", title: workbook.name, subtitle: workbook.status,
          fields: [
            { label: "Rows", value: workbook.total_rows.toLocaleString() },
            { label: "Columns", value: String(workbook.columns_config.length) },
            { label: "Processed", value: `${workbook.completed_rows.toLocaleString()} / ${workbook.total_rows.toLocaleString()}` },
            { label: "Updated", value: Number.isFinite(updated) ? new Date(workbook.updated_at).toLocaleString() : "—" },
          ],
          actions: [{ label: "Open workbook", href }],
        }
        return <li key={workbook.id} className="workbench-row" {...quickLookProps(payload)}>
          <span className="workbench-row-icon" aria-hidden="true"><Table2 /></span>
          <div className="workbench-row-body">
            <Link to={href} className="workbench-row-title" data-nav-item>{workbook.name}</Link>
          </div>
          <div className="workbench-row-meta">
            {workbook.status === "running" && <StatusBadge tone="accent">Running</StatusBadge>}
            {workbook.status === "failed" && <StatusBadge tone="danger">Failed</StatusBadge>}
            {workbook.status === "completed_with_errors" && <StatusBadge tone="danger">Has errors</StatusBadge>}
            <span className="gtm-workbook-details" title={`${workbook.completed_rows} processed · ${workbook.columns_config.length} columns`}>
              {workbook.completed_rows !== workbook.total_rows && workbook.completed_rows > 0 && `${workbook.completed_rows.toLocaleString()} / `}
              {workbook.total_rows.toLocaleString()} {workbook.total_rows === 1 ? "row" : "rows"}
            </span>
            <span className="gtm-workbook-details">{Number.isFinite(updated) ? <time dateTime={workbook.updated_at} title={new Date(workbook.updated_at).toLocaleString()}>{new Date(workbook.updated_at).toLocaleDateString()}</time> : "—"}</span>
          </div>
          <div className="workbench-row-trailing">
            <DropdownMenu>
              <DropdownMenuTrigger ref={element => { if (element) menuTriggers.current.set(workbook.id, element); else menuTriggers.current.delete(workbook.id) }}
                render={<UiButton variant="ghost" size="icon" aria-label={`Actions for ${workbook.name}`} />}>
                <MoreHorizontal aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-36">
                <DropdownMenuItem onClick={event => {
                  const row = (event.currentTarget as HTMLElement).closest("li") ?? menuTriggers.current.get(workbook.id)?.closest("li")
                  const source = row && sourceFromElement(row as HTMLElement)
                  if (source) quickLook.open(source)
                }}>Details</DropdownMenuItem>
                <DropdownMenuItem className="text-destructive" onClick={() => { deleteTrigger.current = menuTriggers.current.get(workbook.id) ?? null; setDeleteError(""); setDeleting(workbook) }}>
                  <Trash2 aria-hidden="true" /> Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </li>
      })}</ul>}
      {pages > 1 && <nav aria-label="Workbook pages" className="gtm-workbook-pagination">
        <Button disabled={page === 1} onClick={() => setFilter("page", String(page - 1))}>Previous</Button><span>Page {page} of {pages}</span><Button disabled={page === pages} onClick={() => setFilter("page", String(page + 1))}>Next</Button>
      </nav>}
    </>}
    </PageContent>
    <AlertDialog.Root open={!!deleting} onOpenChange={(open, details) => {
      if (deletingRef.current) { details.cancel(); return }
      if (!open) setDeleting(null)
    }}>
      <AlertDialog.Popup className="gtm-workbook-dialog" finalFocus={() => deleteTrigger.current?.isConnected ? deleteTrigger.current : document.querySelector<HTMLElement>("[data-page-title]")}>
        <AlertDialog.Header><AlertDialog.Title>Delete {deleting?.name}?</AlertDialog.Title>
        <AlertDialog.Description>Its rows are deleted too. This cannot be undone.</AlertDialog.Description></AlertDialog.Header>
        {deleteError && <AlertDialog.Body><p role="alert" className="text-sm text-destructive">{deleteError}</p></AlertDialog.Body>}
        <AlertDialog.Footer><AlertDialog.Close render={<Button disabled={remove.isPending} />}>Cancel</AlertDialog.Close><Button color="danger" variant="solid" loading={remove.isPending} onClick={() => void deleteSelectedWorkbook()}>Delete workbook</Button></AlertDialog.Footer>
      </AlertDialog.Popup>
    </AlertDialog.Root>
  </div>
}
