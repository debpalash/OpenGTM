// Shared pieces for the engage builders (the rule builder and the sequence
// composer). Flat on the page sheet: no cards, one quiet line of controls.
//
//   * Disclosure           — one folded group of rare options; the summary shows current values.
//   * InsertMenu           — "Insert ▾" menu that hands one token to the field it belongs to.
//   * ConditionFieldPicker — InsertMenu over the scoped workbook columns.
//   * ActionRow            — one ordered action with up/down/remove controls
//                            (arrow-button reorder, fully keyboard accessible).

import type { ReactNode } from "react"
import { ChevronDown, ChevronUp, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import "@/pages/outreach-composer.css"

/** Operator legend shown beneath a condition input (backend-evaluated). */
export const CONDITION_OPERATORS = "==  !=  <  <=  >  >=  and  or"

/** A keyboard-accessible fold. Keeps its fields mounted, so form state survives. */
export function Disclosure({
  label,
  summary,
  children,
}: {
  label: ReactNode
  /** The current values, shown beside the label while folded. */
  summary?: ReactNode
  children: ReactNode
}) {
  return (
    <details className="engage-disclosure">
      <summary>
        {label}
        {summary && <span className="engage-muted">{summary}</span>}
        <ChevronDown aria-hidden="true" className="engage-chevron" />
      </summary>
      <div className="engage-disclosure-body">{children}</div>
    </details>
  )
}

/** A short menu of tokens to splice into the field next to it. */
export function InsertMenu({
  label = "Insert",
  tokens,
  onInsert,
  disabled,
  empty = "Nothing to insert",
}: {
  label?: string
  tokens: { value: string; label: string }[]
  onInsert: (token: string) => void
  disabled?: boolean
  empty?: string
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            disabled={disabled || tokens.length === 0}
          />
        }
      >
        {label}
        <ChevronDown aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-64 overflow-y-auto">
        {tokens.length === 0 ? (
          <DropdownMenuItem disabled>{empty}</DropdownMenuItem>
        ) : (
          tokens.map((t) => (
            <DropdownMenuItem key={t.value} onClick={() => onInsert(t.value)}>
              {t.label}
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * "Insert field ▾" populated with column names from the scoped workbooks.
 * Calls `onInsert(token)` with the field token to splice into the condition.
 */
export function ConditionFieldPicker({
  fields,
  onInsert,
  disabled,
}: {
  fields: { id: string; name: string }[]
  onInsert: (token: string) => void
  disabled?: boolean
}) {
  return (
    <InsertMenu
      label="Insert field"
      disabled={disabled}
      empty="No scoped columns"
      tokens={fields.map((f) => ({ value: `{${f.name}}`, label: f.name }))}
      onInsert={onInsert}
    />
  )
}

/**
 * One ordered action with keyboard-accessible reorder + remove controls.
 * Arrow buttons (not drag) are the canonical a11y pattern: they carry
 * aria-labels and disable at the list ends. A lone action has nothing to
 * reorder, so only Remove shows. The per-type config form is `children`.
 */
export function ActionRow({
  index,
  total,
  label,
  onMoveUp,
  onMoveDown,
  onRemove,
  children,
}: {
  index: number
  total: number
  label: ReactNode
  onMoveUp: () => void
  onMoveDown: () => void
  onRemove: () => void
  children?: ReactNode
}) {
  const n = index + 1
  return (
    <div className="engage-action">
      <div className="engage-action-head">
        <div className="engage-grow">
          <span className="engage-index">{n}</span>
          {label}
        </div>
        {total > 1 && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Move action ${n} up`}
              aria-disabled={index === 0}
              disabled={index === 0}
              onClick={onMoveUp}
            >
              <ChevronUp />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Move action ${n} down`}
              aria-disabled={index === total - 1}
              disabled={index === total - 1}
              onClick={onMoveDown}
            >
              <ChevronDown />
            </Button>
          </>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Remove action ${n}`}
          onClick={onRemove}
        >
          <X />
        </Button>
      </div>
      {children}
    </div>
  )
}
