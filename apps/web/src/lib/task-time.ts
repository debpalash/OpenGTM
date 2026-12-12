import { recordTimestamp } from "./record-overview"

export function taskCreatedAt(value: string | null | undefined): Date | null {
  const time = value ? recordTimestamp(value) : NaN
  return Number.isFinite(time) ? new Date(time) : null
}

export function taskDuration(job: { started_at?: string | null; completed_at?: string | null }, now = Date.now()) {
  if (!job.started_at) return 0
  const start = recordTimestamp(job.started_at)
  const end = job.completed_at ? recordTimestamp(job.completed_at) : now
  return Number.isFinite(end - start) ? Math.max(0, Math.round((end - start) / 1000)) : 0
}
