import { useId, useRef, useState } from "react"
import { Button, Input } from "@/design-system/primitives"
import { useSaveWorkbookColumnWidth } from "@/lib/workbook-hooks"

export function ColumnWidthEditor({ workbookId, columnId, width, onSaved }: {
  workbookId: string; columnId: string; width: number; onSaved: (width: number) => void
}) {
  const id = useId()
  const [draft, setDraft] = useState(String(width))
  const [error, setError] = useState("")
  const [saved, setSaved] = useState(false)
  const busy = useRef(false)
  const mutation = useSaveWorkbookColumnWidth(workbookId)
  return <form noValidate className="grid gap-1.5" onSubmit={async event => {
    event.preventDefault()
    if (busy.current) return
    const value = Number(draft)
    setSaved(false)
    if (!draft.trim() || !Number.isInteger(value) || value < 80 || value > 600) {
      setError("Enter a whole number from 80 to 600.")
      return
    }
    busy.current = true
    setError("")
    try {
      const result = await mutation.mutateAsync({ columnId, width: value })
      onSaved(result.width)
      setSaved(true)
    } catch {
      setError("Width was not saved. Your value is kept; try saving again.")
    } finally { busy.current = false }
  }}>
    <label htmlFor={id} className="text-xs text-muted-foreground">Width (80–600 px)</label>
    <div className="flex gap-2">
      <Input id={id} type="number" min="80" max="600" step="1" value={draft}
        disabled={mutation.isPending} aria-invalid={!!error} aria-describedby={error ? `${id}-help` : undefined}
        onChange={event => { setDraft(event.target.value); setSaved(false); setError("") }} />
      <Button type="submit" disabled={mutation.isPending}>{mutation.isPending ? "Saving…" : "Save width"}</Button>
    </div>
    {error && <p id={`${id}-help`} className="text-xs text-destructive" role="alert">{error}</p>}
    {saved && <p role="status" className="text-xs text-muted-foreground">Width saved.</p>}
  </form>
}
