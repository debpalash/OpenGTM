import { expect, test } from "bun:test"
import { taskCreatedAt, taskDuration } from "../src/lib/task-time"

test("task creation dates accept UTC database strings and preserve offsets", () => {
  expect(taskCreatedAt("2026-12-12 01:30:00")?.toISOString()).toBe("2026-12-12T01:30:00.000Z")
  expect(taskCreatedAt("2026-12-12T07:00:00+05:30")?.toISOString()).toBe("2026-12-12T01:30:00.000Z")
  expect(taskCreatedAt(null)).toBeNull()
  expect(taskCreatedAt("unknown")).toBeNull()
})

test("mixed task time zones and clock skew never produce negative durations", () => {
  const started_at = "2026-12-12 01:30:00"
  expect(taskDuration({ started_at, completed_at: "2026-12-12T07:00:45+05:30" })).toBe(45)
  expect(taskDuration({ started_at }, Date.parse("2026-12-12T01:29:00Z"))).toBe(0)
  expect(taskDuration({ started_at, completed_at: "unknown" })).toBe(0)
})
