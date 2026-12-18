// One email of a sequence: a subject on top of its body, with the delay,
// the personalization menu and Remove in one quiet line above. Shared by the
// new-sequence composer and the draft editor so both read the same.

import { Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { InsertMenu } from "@/components/builder-primitives"
import type { SeqStep } from "@/lib/api"
import { MAX_DELAY_HOURS } from "./sequence-validation"

const FIELDS = [
  { value: "{{company}}", label: "Company" },
  { value: "{{name}}", label: "Name" },
  { value: "{{city}}", label: "City" },
  { value: "{{website}}", label: "Website" },
]

export function StepFields({
  index, step, onChange, onRemove, bodyLabel = "Body", bodyClassName, fields = true,
  subjectPlaceholder, bodyPlaceholder, subjectMax, bodyMax,
}: {
  index: number
  step: SeqStep
  onChange: (field: "subject" | "body_html" | "delay_hours", value: string | number) => void
  onRemove?: () => void
  bodyLabel?: string
  bodyClassName?: string
  /** Offer the personalization menu. */
  fields?: boolean
  subjectPlaceholder?: string
  bodyPlaceholder?: string
  subjectMax?: number
  bodyMax?: number
}) {
  const bodyId = `step-body-${index}`
  const insert = (token: string) => {
    const el = document.getElementById(bodyId) as HTMLTextAreaElement | null
    const from = el?.selectionStart ?? step.body_html.length
    const to = el?.selectionEnd ?? from
    onChange("body_html", step.body_html.slice(0, from) + token + step.body_html.slice(to))
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(from + token.length, from + token.length)
    })
  }
  return (
    <div className="engage-step">
      <div className="engage-step-head">
        <h2>{index === 0 ? "First email" : `Follow-up ${index}`}</h2>
        {index > 0 && (
          <span className="engage-step-delay">
            Wait
            <Input
              type="number"
              min={0}
              max={MAX_DELAY_HOURS}
              aria-label={`Delay hours before step ${index + 1}`}
              value={step.delay_hours}
              onChange={(e) => onChange("delay_hours", Number(e.target.value))}
            />
            hours
          </span>
        )}
        <span className="engage-grow" />
        {fields && <InsertMenu label="Insert field" tokens={FIELDS} onInsert={insert} />}
        {onRemove && (
          <Button type="button" variant="ghost" size="icon" aria-label={`Remove step ${index + 1}`} onClick={onRemove}>
            <Trash2 />
          </Button>
        )}
      </div>
      <Label htmlFor={`step-subj-${index}`} className="sr-only">Subject</Label>
      <Input
        id={`step-subj-${index}`}
        className="engage-subject"
        maxLength={subjectMax}
        placeholder={subjectPlaceholder ?? "Subject"}
        value={step.subject}
        onChange={(e) => onChange("subject", e.target.value)}
      />
      <Label htmlFor={bodyId} className="sr-only">{bodyLabel}</Label>
      <Textarea
        id={bodyId}
        className={`engage-body ${bodyClassName ?? ""}`}
        maxLength={bodyMax}
        placeholder={bodyPlaceholder}
        value={step.body_html}
        onChange={(e) => onChange("body_html", e.target.value)}
      />
    </div>
  )
}
