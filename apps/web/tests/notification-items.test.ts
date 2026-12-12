import { expect, test } from "bun:test"
import { buildNotifications } from "../src/lib/notification-items"

const job = {
  id: "job", status: "failed", workspace_id: "ws", query: "Find accounts",
  completed_at: "", created_at: "2026-01-01T12:00:00",
}
const workbook = {
  id: "book", status: "completed_with_errors", name: "Review",
  updated_at: null, created_at: null,
} as const
const signal = {
  id: "a", title: null, description: null, created_at: null, weight: 7,
  read: 0, workspace_id: "ws",
}

test("nullable signal fields do not hide failed tasks or workbook errors", () => {
  const items = buildNotifications([job], { workbooks: [workbook] }, { signals: [signal] }, "ws")
  expect(items.map(item => item.id)).toEqual(["task:job", "signal:a", "workbook:book"])
  expect(items[1]).toMatchObject({ title: "High-intent signal", description: "", createdAt: null })
  expect(items[2].createdAt).toBeNull()
})

test("unweighted, low weight and read signals do not count as urgent", () => {
  const signals = [{ ...signal, weight: null }, { ...signal, weight: 6 }, { ...signal, read: true }, { ...signal, read: 1 }]
  expect(buildNotifications([], { workbooks: [] }, { signals }, "ws")).toEqual([])
})

test("same timeline sorts Unix seconds, naive UTC timestamps and explicit offsets", () => {
  const book = { ...workbook, created_at: "2026-01-01T13:00:00+02:00" }
  const signals = [{ ...signal, created_at: Date.parse("2026-01-01T12:00:00.500Z") / 1000, read: false }]
  const items = buildNotifications([job], { workbooks: [book] }, { signals }, "ws")
  expect(items.map(item => item.id)).toEqual(["signal:a", "task:job", "workbook:book"])
})

test("invalid and mismatched workspace IDs fail closed before filtering", () => {
  for (const workspace_id of ["other", ""]) {
    const book = { ...workbook, workspace_id }
    const signals = [{ ...signal, read: 1, workspace_id }]
    expect(() => buildNotifications([], { workbooks: [] }, { signals }, "ws")).toThrow("Invalid signals workspace")
    expect(() => buildNotifications([], { workbooks: [book] }, { signals: [] }, "ws")).toThrow("Invalid workbooks workspace")
    expect(() => buildNotifications([{ ...job, workspace_id }], { workbooks: [] }, { signals: [] }, "ws")).toThrow("Invalid tasks workspace")
  }
})

test("malformed signals do not produce a false all-clear", () => {
  for (const bad of [{ read: null }, { title: 7 }, { description: {} }, { weight: "7" }, { created_at: "now" }]) {
    const signals = [{ ...signal, ...bad }]
    expect(() => buildNotifications([], { workbooks: [] }, { signals }, "ws")).toThrow("Invalid signals response")
  }
})
