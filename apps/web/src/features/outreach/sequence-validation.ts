import type { SeqStep } from "@/lib/api"

// Keep the editor aligned with the sequence limits in outreachsequences.go.
export const MAX_DELAY_HOURS = 8760
export const MAX_DAILY_LIMIT = 100000
export const MAX_STEPS = 50

export function stepError(steps: SeqStep[]): string | null {
  if (!steps.length || steps.length > MAX_STEPS) return "Add between 1 and 50 steps"
  if (steps.some(step => !step.subject.trim() || !step.body_html.trim())) return "All steps need a subject and body"
  if (steps.some(({ delay_hours: n }) => !Number.isInteger(n) || n < 0 || n > MAX_DELAY_HOURS)) {
    return "Follow-up delays must be whole hours between 0 and 8,760"
  }
  return null
}

export function deliveryError(limit: string, start: string, end: string): string | null {
  const daily = Number(limit)
  if (!Number.isInteger(daily) || daily < 1 || daily > MAX_DAILY_LIMIT) {
    return "Daily limit must be a whole number between 1 and 100,000"
  }
  const from = Number(start)
  const to = Number(end)
  if (!start.trim() || !end.trim() || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= to || to > 23) {
    return "Choose whole hours from 0 to 23 with the end after the start"
  }
  return null
}
