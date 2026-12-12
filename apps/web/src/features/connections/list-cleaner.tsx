import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react"
import { ArrowLeft, ArrowRight, Check, Copy, Download, FileSpreadsheet, FolderOpen, LockKeyhole, X } from "lucide-react"
import Papa from "papaparse"
import { Button } from "@/components/ui/button"
import { auditList, maxBytes, parseList, reportCsv, type AuditRow, type CompanyList, type CompanySnapshot } from "@/lib/clean-list"
import { downloadData } from "@/lib/records"
import { GlassSurface } from "./glass-surface"
import "./list-cleaner.css"
import { copyText } from "@/lib/insecure-context";

const sample = "Company,Website\nAmazon,https://www.amazon.com/about\nAmazon retail,AMAZON.COM\nApple,apple.com\nStore,shop.apple.com\nUnknown,not a domain\nMicrosoft,microsoft.com"
const pageSize = 100
const filters = ["All", "Keep", "Duplicate", "Review"] as const
const shortcut = window.openGTMDesktop?.mac ? "⌘" : "Ctrl+"

async function loadSnapshot(): Promise<CompanySnapshot[]> {
  const response = await fetch("/global100.json")
  if (!response.ok) throw new Error("Missing bundled company data. Reinstall OpenGTM.")
  return response.json()
}

export function ListCleaner() {
  const picker = useRef<HTMLInputElement>(null)
  const revision = useRef(0)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [source, setSource] = useState<{ name: string; list: CompanyList; snapshot: CompanySnapshot[] }>()

  function clear() {
    revision.current++
    setSource(undefined)
    setBusy(false)
    setError("")
  }

  async function open(value: File | string, name: string) {
    clear()
    const current = revision.current
    setBusy(true)
    try {
      if (typeof value !== "string" && value.size > maxBytes) throw new Error("Choose a file up to 2 MB.")
      const text = typeof value === "string" ? value : await value.text()
      if (current !== revision.current) return
      const list = parseList(text, Papa)
      const snapshot = await loadSnapshot()
      if (current === revision.current) setSource({ name, list, snapshot })
    } catch (reason) {
      if (current === revision.current) setError(reason instanceof Error ? reason.message : "Could not read list.")
    } finally {
      if (current === revision.current) setBusy(false)
    }
  }

  function openFiles(files: FileList) {
    if (files.length !== 1 || !/\.(csv|tsv)$/i.test(files[0].name)) {
      clear()
      setError("Choose one CSV or TSV file.")
      return
    }
    void open(files[0], files[0].name)
  }

  const paste = useEffectEvent((event: ClipboardEvent) => {
    const text = event.clipboardData?.getData("text/plain")
    if (text) { event.preventDefault(); void open(text, "Clipboard") }
  })
  useEffect(() => {
    document.title = "CSV cleaner · OpenGTM"
    const keyboard = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "o") {
        event.preventDefault()
        picker.current?.click()
      }
    }
    window.addEventListener("keydown", keyboard)
    window.addEventListener("paste", paste)
    return () => {
      window.removeEventListener("keydown", keyboard)
      window.removeEventListener("paste", paste)
    }
  }, [])

  return <main className="list-cleaner gtm-glass-backdrop" data-dragging={dragging || undefined}
    onDragOver={event => {
      event.preventDefault()
      if (event.dataTransfer.types.includes("Files")) { event.dataTransfer.dropEffect = "copy"; setDragging(true) }
    }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
    onDrop={event => { event.preventDefault(); setDragging(false); openFiles(event.dataTransfer.files) }}>
    <div className="cleaner-shell">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">CSV cleaner</h1>
        <span className="inline-flex items-center gap-2 text-sm"><LockKeyhole size={15} aria-hidden="true" />Offline · No upload</span>
      </header>
      <input type="file" ref={picker} hidden accept=".csv,.tsv" aria-label="Company list" onChange={event => {
        if (event.target.files?.length) openFiles(event.target.files)
        event.target.value = ""
      }} />
      <GlassSurface className="cleaner-panel">
        {source ? <Results {...source} clear={clear} /> : <div className="cleaner-drop">
          <FileSpreadsheet aria-hidden="true" size={44} strokeWidth={1.4} />
          <h2 className="text-xl font-semibold">Drop a file or paste rows</h2>
          <p>CSV / TSV with headers · 2 MB · 10,000 rows</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={() => picker.current?.click()}><FolderOpen />Open file <kbd>{shortcut}O</kbd></Button>
            <Button variant="outline" onClick={() => void open(sample, "Sample")}>Try sample</Button>
          </div>
          {busy && <p role="status">Reading…</p>}
          {error && <p role="alert">{error}</p>}
        </div>}
      </GlassSurface>
    </div>
  </main>
}

function Results({ name, list, snapshot, clear }: { name: string; list: CompanyList; snapshot: CompanySnapshot[]; clear: () => void }) {
  const [column, setColumn] = useState(list.column)
  const [filter, setFilter] = useState<typeof filters[number]>("All")
  const [page, setPage] = useState(0)
  const [copyStatus, setCopyStatus] = useState("")
  const report = useMemo(() => column < 0 ? [] : auditList(list.rows, column, snapshot), [list, column, snapshot])
  const groups = useMemo(() => {
    const rows: Record<typeof filters[number], AuditRow[]> = { All: report, Keep: [], Duplicate: [], Review: [] }
    for (const row of report) rows[row.status].push(row)
    return rows
  }, [report])
  const rows = groups[filter]
  const start = page * pageSize
  const base = name.replace(/\.(csv|tsv)$/i, "")
  function save(unique: boolean) {
    const csv = reportCsv(list.headers, unique ? groups.Keep : report, Papa)
    downloadData("\uFEFF" + csv, `${base}-${unique ? "unique" : "report"}.csv`, "text/csv;charset=utf-8")
  }
  async function copyDomains() {
    const copied = await copyText(groups.Keep.map(row => row.host).join("\n"))
    setCopyStatus(copied ? "Copied" : "Clipboard unavailable. Save the CSV instead.")
  }
  return <div className="grid min-w-0 gap-4">
    <div className="flex min-w-0 flex-wrap items-center gap-3">
      <h2 className="min-w-0 flex-1 truncate text-lg font-semibold" title={name}>{name}</h2>
      <Button variant="outline" onClick={clear}><X />Clear</Button>
    </div>
    <label className="flex flex-wrap items-center gap-3 font-medium">Website column
      <select className="rounded-lg border bg-background p-2" value={column} onChange={event => {
        setColumn(Number(event.target.value)); setPage(0); setFilter("All"); setCopyStatus("")
      }}>
        <option value={-1} disabled>Choose…</option>
        {list.headers.map((heading, index) => <option key={heading} value={index}>{heading}</option>)}
      </select>
    </label>
    {column >= 0 && <>
      <div role="group" aria-label="Filter preview" className="flex flex-wrap gap-2">
        {filters.map(key => <Button key={key} aria-pressed={key === filter} variant={key === filter ? "default" : "outline"}
          onClick={() => { setFilter(key); setPage(0) }}>{key} · {groups[key].length}</Button>)}
      </div>
      <div key={`${column}:${filter}:${start}`} className="cleaner-table" role="region" aria-label="Company preview" tabIndex={0}>
        <table><thead><tr><th>Row</th><th>Original</th><th>Host</th><th>Status</th><th>Global 100</th></tr></thead>
          <tbody>{rows.slice(start, start + pageSize).map(row => <tr key={row.row}>
            <td>{row.row}</td><td>{row.values[column] || "—"}</td><td>{row.host ?? "—"}</td>
            <td>{row.status}{row.duplicateOf && ` → #${row.duplicateOf}`}</td><td>{row.account?.name ?? "—"}</td>
          </tr>)}</tbody>
        </table>
        {!rows.length && <p className="p-6 text-center">No matching rows</p>}
      </div>
      {rows.length > pageSize && <div className="flex items-center justify-end gap-2">
        <span role="status">{start + 1}–{Math.min(start + pageSize, rows.length)} / {rows.length}</span>
        <Button variant="outline" size="icon" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}><ArrowLeft /></Button>
        <Button variant="outline" size="icon" aria-label="Next page" disabled={start + pageSize >= rows.length} onClick={() => setPage(page + 1)}><ArrowRight /></Button>
      </div>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={!groups.Keep.length} onClick={() => save(true)}><Download />Save unique · {groups.Keep.length}</Button>
        <Button variant="outline" onClick={() => save(false)}><Download />Full report · {report.length}</Button>
        <Button variant="outline" disabled={!groups.Keep.length} onClick={copyDomains}>{copyStatus === "Copied" ? <Check /> : <Copy />}Copy domains</Button>
      </div>
      <p role="status">{copyStatus || "Unique keeps the first row per valid host. Filters affect preview only."}</p>
    </>}
  </div>
}
