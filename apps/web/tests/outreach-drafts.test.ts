import { expect, test } from "bun:test"
import type { SeqStep } from "../src/lib/api"
import { deliveryError, stepError } from "../src/features/outreach/sequence-validation"
import {
  DRAFT_LIMITS, DraftStore, reconcileDraft, sameSteps, saveDraft, stepsAsText, toEditorSteps, toStoredSteps,
  type DraftScope, type LocalDraft, type SaveDeps, type ServerSequence, type ServerState,
} from "../src/lib/offline/outreach-drafts"

const me: DraftScope = { server: "https://gtm.example.org", userId: 7, workspaceId: "ws-1" }
const step = (body: string, subject = "Intro", number = 0): SeqStep =>
  ({ step_number: number, subject, body_html: body, delay_hours: number ? 72 : 0 })
const R1 = "2026-11-27T12:00:00+00:00"
const R2 = "2026-11-28T08:30:00+00:00"
const R3 = "2026-11-28T09:00:00+00:00"
const base = [step("<p>Hello {{name}}</p>")]

test("delivery settings enforce the Go API's integer bounds without truncating input", () => {
  expect(deliveryError("100000", "0", "23")).toBeNull()
  for (const bad of ["1.5", "-1", "100001", ""]) expect(deliveryError(bad, "9", "17")).toBeTruthy()
  for (const bad of ["", "9.5", "17"]) expect(deliveryError("50", bad, "17")).toBeTruthy()
  for (const bad of ["9", "24", "17.5"]) expect(deliveryError("50", "9", bad)).toBeTruthy()
  expect(stepError([step("Hello"), { ...step("Follow up"), delay_hours: 8760 }])).toBeNull()
  for (const bad of [-1, 1.5, 8761]) expect(stepError([{ ...step("Hello"), delay_hours: bad }])).toBeTruthy()
})

function draft(body: string, overrides: Partial<LocalDraft> = {}): LocalDraft {
  return {
    v: 1, scope: me, sequenceId: "seq-1", sequenceName: "Northwind introduction",
    baseUpdatedAt: R1, baseSteps: base, steps: [step(body)], savedAt: 1000, ...overrides,
  }
}
const server = (updated_at: string, body: string, status = "draft"): ServerState =>
  ({ kind: "found", sequence: { status, updated_at, steps: [step(body)] } })

function memoryStorage() {
  const values = new Map<string, string>()
  const storage = {
    get length() { return values.size },
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
    key: (index: number) => [...values.keys()][index] ?? null,
  }
  return { values, storage }
}

// ── Editor text ↔ stored HTML ────────────────────────────────────────────

test("plain bodies round-trip through the editor and untouched markup is preserved", () => {
  const stored = [step("<p>Hi {{name}},<br>A &lt; B &amp; C</p>"), step("<table><tr><td>Rich</td></tr></table>", "Rich", 1)]
  const edited = toEditorSteps(stored)
  expect(edited[0].body_html).toBe("Hi {{name}},\nA < B & C")
  expect(edited[1].body_html).toBe("<table><tr><td>Rich</td></tr></table>")
  expect(sameSteps(toStoredSteps(edited, stored), stored)).toBe(true)
  expect(toStoredSteps([step("New <b>"), edited[1]], stored)[0].body_html).toBe("<p>New &lt;b&gt;</p>")
  expect(stepsAsText(edited)).toBe(
    "Initial email\nSubject: Intro\n\nHi {{name}},\nA < B & C\n\n---\n\nFollow-up 1\nSubject: Rich\n\n<table><tr><td>Rich</td></tr></table>")
})

// ── Device storage ───────────────────────────────────────────────────────

test("a draft is only returned to the server, account and workspace that wrote it", () => {
  const { storage } = memoryStorage()
  const store = new DraftStore(storage)
  expect(store.save(draft("Mine"))).toBe(true)
  expect(store.load(me, "seq-1")?.steps[0].body_html).toBe("Mine")
  expect(store.load({ ...me, userId: 8 }, "seq-1")).toBeNull()
  expect(store.load({ ...me, workspaceId: "ws-2" }, "seq-1")).toBeNull()
  expect(store.load({ ...me, server: "https://other.example.org" }, "seq-1")).toBeNull()
  expect(store.load(me, "seq-2")).toBeNull()
  expect(store.list(me).map((item) => item.sequenceId)).toEqual(["seq-1"])
})

test("a stored entry that was tampered with or filed under another scope is ignored", () => {
  const { storage, values } = memoryStorage()
  const store = new DraftStore(storage)
  store.save(draft("Mine"))
  const [key] = [...values.keys()]
  values.set(key, JSON.stringify(draft("Theirs", { scope: { ...me, userId: 8 } })))
  expect(store.load(me, "seq-1")).toBeNull()
  expect(store.list(me)).toEqual([])
  values.set(key, "{not json")
  expect(store.load(me, "seq-1")).toBeNull()
  values.set(key, JSON.stringify({ ...draft("Mine"), steps: [{ subject: 1 }] }))
  expect(store.load(me, "seq-1")).toBeNull()
})

test("the device keeps a bounded number of drafts and refuses oversized ones", () => {
  const { storage, values } = memoryStorage()
  const store = new DraftStore(storage)
  for (let index = 0; index < DRAFT_LIMITS.maxDrafts + 3; index++) {
    expect(store.save(draft("Body", { sequenceId: `seq-${index}`, savedAt: index }))).toBe(true)
  }
  expect(values.size).toBe(DRAFT_LIMITS.maxDrafts)
  // The least recently edited went first; the newest is still there.
  expect(store.load(me, "seq-0")).toBeNull()
  expect(store.load(me, `seq-${DRAFT_LIMITS.maxDrafts + 2}`)).not.toBeNull()
  expect(store.save(draft("x".repeat(DRAFT_LIMITS.maxDraftBytes)))).toBe(false)
})

test("storage that refuses writes reports it instead of pretending the draft is safe", () => {
  const { storage } = memoryStorage()
  const store = new DraftStore({ ...storage, length: 0, setItem: () => { throw new Error("QuotaExceededError") } })
  expect(store.save(draft("Mine"))).toBe(false)
})

test("failed writes keep previous drafts and the byte bound counts Unicode", () => {
  const { storage, values } = memoryStorage()
  const store = new DraftStore(storage)
  for (let i = 0; i < DRAFT_LIMITS.maxDrafts; i++) {
    store.save(draft("Mine", { sequenceId: String(i), savedAt: i }))
  }
  expect(store.save(draft("界".repeat(90000)))).toBe(false)
  storage.setItem = () => { throw new Error("QuotaExceededError") }
  expect(store.save(draft("New"))).toBe(false)
  expect(values.size).toBe(DRAFT_LIMITS.maxDrafts)
  expect(store.load(me, "0")?.steps[0].body_html).toBe("Mine")
})

test("completing a save only removes this tab's stored version, even for same-time edits", () => {
  const { storage } = memoryStorage()
  const first = new DraftStore(storage)
  const second = new DraftStore(storage)
  const submitted = draft("Submitted")
  first.save(submitted)
  for (const changed of [draft("Newer", { savedAt: 1001 }), draft("Same millisecond")]) {
    second.save(changed)
    first.removeIfUnchanged(submitted)
    expect(second.load(me, "seq-1")).toEqual(changed)
  }
  second.removeIfUnchanged(second.load(me, "seq-1")!)
  expect(first.load(me, "seq-1")).toBeNull()
})

test("sign-out removes that account's drafts on that server and nothing else", () => {
  const { storage } = memoryStorage()
  const store = new DraftStore(storage)
  const colleague = { ...me, userId: 71 } // shares a prefix with user 7
  const elsewhere = { ...me, server: "https://gtm.example.org.evil.test" }
  store.save(draft("Mine"))
  store.save(draft("Mine too", { scope: { ...me, workspaceId: "ws-2" } }))
  store.save(draft("Colleague", { scope: colleague }))
  store.save(draft("Elsewhere", { scope: elsewhere }))
  expect(store.count(me.server, me.userId)).toBe(2)
  expect(store.clear(me.server, me.userId)).toBe(2)
  expect(store.load(me, "seq-1")).toBeNull()
  expect(store.load(colleague, "seq-1")).not.toBeNull()
  expect(store.load(elsewhere, "seq-1")).not.toBeNull()
  expect(store.clear(me.server)).toBe(1)
  expect(store.load(elsewhere, "seq-1")).not.toBeNull()
})

// ── Reconciliation ───────────────────────────────────────────────────────

test("edits made under another account, workspace or server are never applied", () => {
  const current = server(R1, "<p>Hello {{name}}</p>")
  for (const identity of [{ ...me, userId: 8 }, { ...me, workspaceId: "ws-2" }, { ...me, server: "https://other.example.org" }]) {
    expect(reconcileDraft(draft("Mine"), identity, current)).toEqual({ kind: "identity-mismatch" })
  }
  // The same account compares equal whether the id arrived as a number or a string.
  expect(reconcileDraft(draft("Mine"), { ...me, userId: "7" }, current).kind).toBe("ready")
})

test("an unchanged server revision is ready to save against", () => {
  expect(reconcileDraft(draft("Mine"), me, server(R1, "<p>Hello {{name}}</p>"))).toEqual({ kind: "ready", baseUpdatedAt: R1 })
})

test("a changed revision with different steps is a conflict carrying the server's version", () => {
  const outcome = reconcileDraft(draft("Mine"), me, server(R2, "<p>Theirs</p>"))
  expect(outcome.kind).toBe("conflict")
  expect((outcome as { server: ServerSequence }).server).toEqual({ status: "draft", updated_at: R2, steps: [step("<p>Theirs</p>")] })
})

test("a revision that moved without touching the steps is saved against the new revision", () => {
  expect(reconcileDraft(draft("Mine"), me, server(R2, "<p>Hello {{name}}</p>"))).toEqual({ kind: "ready", baseUpdatedAt: R2 })
})

test("when the server already holds the same text there is nothing to save or to resolve", () => {
  expect(reconcileDraft(draft("Mine"), me, server(R2, "<p>Mine</p>")).kind).toBe("unchanged")
})

test("an activated or deleted sequence cannot take the edits", () => {
  expect(reconcileDraft(draft("Mine"), me, server(R1, "<p>Hello {{name}}</p>", "active")).kind).toBe("locked")
  expect(reconcileDraft(draft("Mine"), me, { kind: "missing" })).toEqual({ kind: "missing" })
})

// ── Saving ───────────────────────────────────────────────────────────────

/** A server whose state the test moves, recording every call the save makes. */
function fakeServer(states: ServerState[], options: { identity?: DraftScope; rejectPut?: number } = {}) {
  const calls: string[] = []
  const puts: { base: string | null; steps: SeqStep[] }[] = []
  let reads = 0
  let rejections = options.rejectPut ?? 0
  const deps: SaveDeps = {
    workspaceId: () => me.workspaceId,
    identity: async () => { calls.push("identity"); return options.identity ?? me },
    current: async () => { calls.push("read"); return states[Math.min(reads++, states.length - 1)] },
    put: async (_id, baseUpdatedAt, steps) => {
      calls.push("put")
      if (rejections-- > 0) return false
      puts.push({ base: baseUpdatedAt, steps })
      return true
    },
  }
  return { deps, calls, puts }
}

test("saving checks identity, then the server revision, and only then writes", async () => {
  const { deps, calls, puts } = fakeServer([server(R1, "<p>Hello {{name}}</p>")])
  expect(await saveDraft(deps, draft("Mine"))).toEqual({ kind: "saved" })
  expect(calls).toEqual(["identity", "read", "put"])
  expect(puts).toEqual([{ base: R1, steps: [step("<p>Mine</p>")] }])
})

test("a different signed-in account stops the save before anything is written", async () => {
  const { deps, calls } = fakeServer([server(R1, "<p>Hello {{name}}</p>")], { identity: { ...me, userId: 8 } })
  expect(await saveDraft(deps, draft("Mine"))).toEqual({ kind: "identity-mismatch" })
  expect(calls).toEqual(["identity"])
})

test("changing workspace during the revision read stops the save", async () => {
  const { deps, calls } = fakeServer([server(R1, "<p>Hello {{name}}</p>")])
  deps.workspaceId = () => calls.includes("read") ? "ws-2" : me.workspaceId
  expect(await saveDraft(deps, draft("Mine"))).toEqual({ kind: "identity-mismatch" })
  expect(calls).toEqual(["identity", "read"])
})

test("a conflict is returned for review, never written over", async () => {
  const { deps, calls } = fakeServer([server(R2, "<p>Theirs</p>")])
  expect((await saveDraft(deps, draft("Mine"))).kind).toBe("conflict")
  expect(calls).toEqual(["identity", "read"])
})

test("keeping mine writes against exactly the revision the user reviewed", async () => {
  const { deps, puts } = fakeServer([server(R2, "<p>Theirs</p>")])
  expect(await saveDraft(deps, draft("Mine"), R2)).toEqual({ kind: "saved" })
  expect(puts).toEqual([{ base: R2, steps: [step("<p>Mine</p>")] }])
})

test("keeping mine does not overwrite a revision newer than the one reviewed", async () => {
  const { deps, calls } = fakeServer([server(R3, "<p>Newer still</p>")])
  const outcome = await saveDraft(deps, draft("Mine"), R2)
  expect(outcome.kind).toBe("conflict")
  expect((outcome as { server: ServerSequence }).server.updated_at).toBe(R3)
  expect(calls).not.toContain("put")
})

test("a 409 between the check and the write surfaces the new server version", async () => {
  // First read: unchanged. The PUT is rejected. Second read: someone else saved.
  const { deps, calls, puts } = fakeServer([server(R1, "<p>Hello {{name}}</p>"), server(R2, "<p>Theirs</p>")], { rejectPut: 1 })
  const outcome = await saveDraft(deps, draft("Mine"))
  expect(outcome.kind).toBe("conflict")
  expect((outcome as { server: ServerSequence }).server.updated_at).toBe(R2)
  expect(calls).toEqual(["identity", "read", "put", "read"])
  expect(puts).toEqual([])
})

test("a 409 after keeping mine is not retried against a revision the user has not seen", async () => {
  const { deps, calls } = fakeServer([server(R2, "<p>Theirs</p>"), server(R3, "<p>Newer still</p>")], { rejectPut: 1 })
  const outcome = await saveDraft(deps, draft("Mine"), R2)
  expect(outcome.kind).toBe("conflict")
  expect((outcome as { server: ServerSequence }).server.updated_at).toBe(R3)
  expect(calls.filter((call) => call === "put")).toHaveLength(1)
})

test("a write that keeps being rejected ends in a review, not a loop", async () => {
  const { deps, calls } = fakeServer([server(R1, "<p>Hello {{name}}</p>")], { rejectPut: 5 })
  const outcome = await saveDraft(deps, draft("Mine"))
  expect(outcome.kind).toBe("conflict")
  expect(calls.filter((call) => call === "put")).toHaveLength(2)
})

test("a sequence activated after a second rejected save cannot offer an overwrite", async () => {
  const { deps } = fakeServer([
    server(R1, "<p>Hello {{name}}</p>"), server(R2, "<p>Hello {{name}}</p>"), server(R3, "Locked", "active")
  ], { rejectPut: 2 })
  expect((await saveDraft(deps, draft("Mine"))).kind).toBe("locked")
})

test("a sequence activated while offline reports locked and writes nothing", async () => {
  const { deps, calls } = fakeServer([server(R2, "<p>Hello {{name}}</p>", "active")])
  expect((await saveDraft(deps, draft("Mine"))).kind).toBe("locked")
  expect(calls).not.toContain("put")
})
