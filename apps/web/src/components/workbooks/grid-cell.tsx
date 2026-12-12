import { useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from "react"
import { Loader2, Pencil, X } from "lucide-react"
import { toast } from "@/lib/notify"

type Field = {
  label: string
  value: string
  save: (value: string) => Promise<unknown>
}

type Props = ComponentPropsWithoutRef<"td"> & {
  field?: Field
  onStep: (key: "Tab" | "Enter", reverse: boolean) => void
  lastCell: boolean
}

// Keep the input attached to the keyed grid cell, outside the column renderer.
// Column definitions and server values can refresh while the user is typing.
export function WorkbookGridCell({ field, onStep, lastCell, children, onKeyDown, ...props }: Props) {
  const [edit, setEdit] = useState<{ original: string; draft: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  // Closing the editor can fire blur before React unmounts the input.
  // Keep the guard set until a new edit begins, even after save resolves.
  const closing = useRef(false)
  const editing = !!field && !!edit
  const changed = editing && edit.original !== field.value

  useLayoutEffect(() => {
    if (!editing) return
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [editing])

  useEffect(() => {
    if (changed && !saving) toast.error("This cell changed elsewhere. Discard your edit to see the latest value.")
  }, [changed, saving])

  function begin() {
    if (!field || edit) return
    closing.current = false
    setFailed(false)
    setEdit({ original: field.value, draft: field.value })
  }

  function discard() {
    if (closing.current) return
    closing.current = true
    const cell = input.current?.closest("td")
    setEdit(null)
    requestAnimationFrame(() => cell?.focus({ preventScroll: true }))
  }

  async function commit(key?: "Enter" | "Tab", reverse = false) {
    if (!field || !edit || closing.current) return
    // A failed write needs an explicit retry. Blurring the error must not
    // silently resubmit it. A refreshed value must never be overwritten.
    if (changed || (failed && !key)) return
    closing.current = true
    if (edit.draft !== edit.original) {
      setSaving(true)
      try {
        await field.save(edit.draft)
      } catch {
        closing.current = false
        setSaving(false)
        setFailed(true)
        toast.error("Cell not saved. Press Enter to retry or Escape to cancel.")
        return
      }
    }
    const focused = input.current === document.activeElement
    setEdit(null)
    setSaving(false)
    // Only move focus if the user has not clicked away during the request.
    if (key && focused) onStep(key, reverse)
  }

  return <td {...props}
    aria-keyshortcuts={field && !editing ? "Enter F2" : undefined}
    onDoubleClick={event => {
      if (!(event.target as HTMLElement).closest("button, a, input, [role=dialog]")) begin()
    }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return
      if (field && event.target === event.currentTarget && !event.ctrlKey && !event.metaKey
        && !event.altKey && !event.shiftKey && (event.key === "F2" || event.key === "Enter")) {
        event.preventDefault()
        begin()
        input.current?.focus()
        return
      }
      onKeyDown?.(event)
    }}>
    {field && edit ? <div className="workbook-inline-editor">
      <input ref={input} aria-label={`Edit ${field.label}`} value={edit.draft}
        readOnly={saving} aria-busy={saving} aria-invalid={failed || changed}
        onChange={event => setEdit({ ...edit, draft: event.target.value })}
        onBlur={() => void commit()}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === "Escape") {
            event.preventDefault()
            discard()
          } else if (event.key === "Enter" || event.key === "Tab") {
            if (event.key === "Tab" && (changed || saving || (!event.shiftKey && lastCell))) return
            event.preventDefault()
            void commit(event.key, event.shiftKey)
          }
        }}
      />
      {saving && <Loader2 aria-hidden="true" className="absolute right-2 size-4 motion-safe:animate-spin" />}
      {!saving && (changed || failed) && (
        <button type="button" aria-label="Discard edit" title="Discard edit (Esc)" onClick={discard} className="workbook-edit-button">
          <X aria-hidden="true" className="size-4" />
        </button>
      )}
    </div> : field ? <div className="workbook-input-cell">
      {children}
      <button type="button" tabIndex={-1} aria-label={`Edit ${field.label}`} title="Edit cell (Enter or F2)"
        onClick={begin} className="workbook-edit-button">
        <Pencil aria-hidden="true" className="size-3.5" />
      </button>
    </div> : children}
  </td>
}
