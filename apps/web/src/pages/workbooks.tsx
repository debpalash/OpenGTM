import { useEffect, useRef, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { LayoutTemplate, Search, SlidersHorizontal, Table2, Trash2 } from "lucide-react"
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
  const deleteTrigger = useRef<HTMLButtonElement | null>(null)
  const heading = useRef<HTMLHeadingElement | null>(null)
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

  return <div className="gtm-workbook-list workbench-page">
    <h1 ref={heading} tabIndex={-1} data-page-title className="sr-only">Workbooks</h1>
    <div className="gtm-workbook-toolbar">
      {(all.length > 0 || searchDraft || status !== "all") && <>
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
      </>}
      <div className="gtm-workbook-actions">
        <Button variant="ghost" aria-label={showTemplates ? "Hide templates" : "Browse templates"} title="Templates"
          aria-expanded={showTemplates} aria-controls="workbook-templates" onClick={() => setShowTemplates(!showTemplates)}>
          <LayoutTemplate aria-hidden="true" className="size-4" />
          <span>Templates</span>
        </Button>
        <CreateWorkbookDialog />
      </div>
    </div>
    {showTemplates && <div id="workbook-templates"><TemplateGallery /></div>}
    {query.isPending && <div role="status" className="gtm-data-state">Loading workbooks…</div>}
    {query.isError && <div role="alert" className="gtm-data-state"><p>{query.error.message}</p><Button onClick={() => void query.refetch()} loading={query.isFetching}>Retry workbooks</Button></div>}
    {!query.isPending && !query.isError && <>
      {all.length > 0 && <p className="sr-only" role="status">{filtered.length} {filtered.length === 1 ? "workbook" : "workbooks"}{filtered.length !== all.length ? ` of ${all.length}` : ""}</p>}
      {!filtered.length ? <div className="gtm-data-state">
        <Table2 aria-hidden="true" className="size-6" />
        <h2>{all.length ? "No matching workbooks" : "No workbooks yet"}</h2>
        {all.length > 0 && <Button onClick={() => setParams({})}>Clear filters</Button>}
      </div> : <div className="gtm-workbook-table-scroll" role="region" aria-label="Workbooks table" tabIndex={0}>
        <table className="gtm-workbook-table">
          <thead><tr><th scope="col">Workbook</th><th scope="col">Status</th><th scope="col" className="gtm-workbook-details">Rows</th><th scope="col" className="gtm-workbook-details">Updated</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{visible.map(workbook => <tr key={workbook.id} {...quickLookProps({
            kind: "Workbook", title: workbook.name, subtitle: workbook.status,
            fields: [
              { label: "Rows", value: workbook.total_rows.toLocaleString() },
              { label: "Columns", value: String(workbook.columns_config.length) },
              { label: "Processed", value: `${workbook.completed_rows.toLocaleString()} / ${workbook.total_rows.toLocaleString()}` },
              { label: "Updated", value: Number.isFinite(Date.parse(workbook.updated_at)) ? new Date(workbook.updated_at).toLocaleString() : "—" },
            ],
            actions: [{ label: "Open workbook", href: `/workbooks/${encodeURIComponent(workbook.id)}` }],
          })}>
            <td><Link to={`/workbooks/${encodeURIComponent(workbook.id)}`} className="gtm-workbook-link"><Table2 aria-hidden="true" className="size-4 shrink-0" /><span>{workbook.name}</span></Link></td>
            <td>
              <button type="button" className="gtm-workbook-preview" title="Workbook details" aria-haspopup="dialog"
                aria-label={`${workbook.status.replaceAll("_", " ")} · Details for ${workbook.name}`}
                onClick={event => {
                  const row = event.currentTarget.closest("tr")
                  const source = row && sourceFromElement(row)
                  if (source) quickLook.open(source)
                }}>
                <span className="gtm-workbook-status" data-status={workbook.status}>{workbook.status === "completed_with_errors" ? "complete with errors" : workbook.status}</span>
              </button>
            </td>
            <td className="gtm-workbook-details">
              <span title={`${workbook.completed_rows} processed · ${workbook.columns_config.length} columns`}>
                {workbook.completed_rows !== workbook.total_rows && workbook.completed_rows > 0 &&
                  <span className="text-muted-foreground">{workbook.completed_rows.toLocaleString()} / </span>}
                {workbook.total_rows.toLocaleString()}
              </span>
            </td>
            <td className="gtm-workbook-details">{Number.isFinite(Date.parse(workbook.updated_at)) ? <time dateTime={workbook.updated_at} title={new Date(workbook.updated_at).toLocaleString()}>{new Date(workbook.updated_at).toLocaleDateString()}</time> : "—"}</td>
            <td><Button variant="ghost" size="sm" aria-label={`Delete ${workbook.name}`} onClick={event => { deleteTrigger.current = event.currentTarget; setDeleteError(""); setDeleting(workbook) }}><Trash2 aria-hidden="true" className="size-4" /></Button></td>
          </tr>)}</tbody>
        </table>
      </div>}
      {pages > 1 && <nav aria-label="Workbook pages" className="gtm-workbook-pagination">
        <Button disabled={page === 1} onClick={() => setFilter("page", String(page - 1))}>Previous</Button><span>Page {page} of {pages}</span><Button disabled={page === pages} onClick={() => setFilter("page", String(page + 1))}>Next</Button>
      </nav>}
    </>}
    <AlertDialog.Root open={!!deleting} onOpenChange={(open, details) => {
      if (deletingRef.current) { details.cancel(); return }
      if (!open) setDeleting(null)
    }}>
      <AlertDialog.Popup className="gtm-workbook-dialog" finalFocus={() => deleteTrigger.current?.isConnected ? deleteTrigger.current : heading.current}>
        <AlertDialog.Header><AlertDialog.Title>Delete {deleting?.name}?</AlertDialog.Title>
        <AlertDialog.Description>This permanently deletes this workbook and its rows. This cannot be undone.</AlertDialog.Description></AlertDialog.Header>
        {deleteError && <AlertDialog.Body><p role="alert" className="text-sm text-destructive">{deleteError}</p></AlertDialog.Body>}
        <AlertDialog.Footer><AlertDialog.Close render={<Button disabled={remove.isPending} />}>Cancel</AlertDialog.Close><Button color="danger" variant="solid" loading={remove.isPending} onClick={() => void deleteSelectedWorkbook()}>Delete workbook</Button></AlertDialog.Footer>
      </AlertDialog.Popup>
    </AlertDialog.Root>
  </div>
}
