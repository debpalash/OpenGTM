import { useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import { toast } from "@/lib/notify"
import { Button } from "@/design-system/primitives"
import { fetchWorkbookTemplates, createWorkbookFromTemplate } from "@/lib/workbook-templates-api"
import { workbookKeys } from "@/lib/workbook-hooks"
import { NativeSelect } from "@/components/ui/native-select"
import { SectionHeading } from "@/design-system/patterns/workbench"

export function TemplateGallery() {
  const [category, setCategory] = useState("")
  const query = useQuery({ queryKey: ["workbook-templates", category], queryFn: ({ signal }) => fetchWorkbookTemplates(category, signal) })
  const client = useQueryClient()
  const navigate = useNavigate()
  const busy = useRef(false)
  const create = useMutation({ mutationFn: createWorkbookFromTemplate })

  async function useTemplate(id: string) {
    if (busy.current) return
    busy.current = true
    try {
      const workbook = await create.mutateAsync(id)
      await client.invalidateQueries({ queryKey: workbookKeys.list() })
      toast.success("Workbook created from template")
      navigate(`/workbooks/${encodeURIComponent(workbook.id)}`)
    } catch { /* The mutation error is rendered in the gallery. */ }
    finally { busy.current = false }
  }

  return <section aria-label="Workbook templates" className="grid gap-2 pb-4">
    <SectionHeading title="Templates" action={<NativeSelect aria-label="Category" value={category} onChange={event => setCategory(event.target.value)} disabled={create.isPending}>
      <option value="">All categories</option>{["sales", "recruiting", "research", "agency", "signals"].map(value => <option key={value} value={value}>{value}</option>)}
    </NativeSelect>} />
    {query.isPending && <p role="status" className="text-sm text-muted-foreground">Loading templates…</p>}
    {query.isError && <div role="alert" className="space-y-2"><p>{query.error.message}</p><Button onClick={() => void query.refetch()}>Retry templates</Button></div>}
    {create.isError && <p role="alert" className="text-sm text-destructive">{create.error.message}</p>}
    {!query.isPending && !query.isError && !query.data?.length && <p className="text-sm text-muted-foreground">No templates in this category.</p>}
    <ul className="workbench-list">{query.data?.map(template => {
      const creating = create.isPending && create.variables === template.id
      return <li key={template.id} className="workbench-row">
        <div className="workbench-row-body">
          <span className="workbench-row-title">{template.name}</span>
          {template.description && <div className="workbench-row-detail">{template.description}</div>}
        </div>
        <div className="workbench-row-meta">{template.columns?.length ?? 0} columns</div>
        <div className="workbench-row-trailing"><Button onClick={() => void useTemplate(template.id)} disabled={create.isPending}
          aria-label={`Use ${template.name}`} aria-busy={creating}>{creating ? "Creating…" : "Use"}</Button></div>
      </li>
    })}</ul>
  </section>
}
