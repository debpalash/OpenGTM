// Unsaved edits to an outreach sequence draft, kept on the device with the
// server revision they started from. Nothing here writes to the server on its
// own: reconcileDraft() decides what a save would do, and saveDraft() runs only
// from the user's action after checking the signed-in identity and the
// server's current revision.
//
// The same shape (scope + record id + base revision + base content + local
// content) extends to any record with optimistic concurrency, such as company
// field edits; only outreach sequence drafts use it today.

import type { SeqStep } from "../api"

export interface DraftScope { server: string; userId: number | string; workspaceId: string }

export interface LocalDraft {
  v: 1
  scope: DraftScope
  sequenceId: string
  sequenceName: string
  /** Server revision the edits started from. */
  baseUpdatedAt: string | null
  /** Server steps at that revision, as stored. */
  baseSteps: SeqStep[]
  /** The editor's steps. Simple bodies are plain text; see toEditorSteps. */
  steps: SeqStep[]
  savedAt: number
}

export interface ServerSequence { status: string; updated_at: string | null; steps: SeqStep[] }

// ── Editor text ↔ stored HTML ─────────────────────────────────────────────

/** A stored body the editor can show as plain text, or null when it is richer HTML. */
export function plainDraftBody(html: string): string | null {
  if (!html.includes("<")) return html
  if (!/^<p>(?:[^<&]|<br>|&(?:lt|gt|amp);)*<\/p>$/.test(html)) return null
  return html.slice(3, -4).replaceAll("<br>", "\n").replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">").replaceAll("&amp;", "&")
}

export function emailParagraph(text: string) {
  return "<p>" + text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replace(/\r?\n/g, "<br>") + "</p>"
}

export function toEditorSteps(stored: SeqStep[]): SeqStep[] {
  return stored.map((step) => ({ ...step, body_html: plainDraftBody(step.body_html) ?? step.body_html }))
}

/** Editor steps as they would be stored, keeping the original markup of bodies the user did not change. */
export function toStoredSteps(edited: SeqStep[], base: SeqStep[]): SeqStep[] {
  return edited.map((step, index) => {
    const original = base[index]?.body_html
    if (original === undefined) return { ...step, body_html: emailParagraph(step.body_html) }
    const plain = plainDraftBody(original)
    const html = plain === step.body_html ? original : plain === null ? step.body_html : emailParagraph(step.body_html)
    return { ...step, body_html: html }
  })
}

export function sameSteps(a: SeqStep[], b: SeqStep[]): boolean {
  return a.length === b.length && a.every((step, index) => {
    const other = b[index]
    return step.step_number === other.step_number && step.subject === other.subject &&
      step.body_html === other.body_html && step.delay_hours === other.delay_hours
  })
}

/** Plain text of the editor's steps, for copying edits out of the app. */
export function stepsAsText(steps: SeqStep[]): string {
  return steps.map((step, index) =>
    `${index === 0 ? "Initial email" : `Follow-up ${index}`}\nSubject: ${step.subject}\n\n${step.body_html}`
  ).join("\n\n---\n\n")
}

// ── Local storage ─────────────────────────────────────────────────────────

export const DRAFT_LIMITS = { maxDrafts: 20, maxDraftBytes: 256_000 }
const PREFIX = "opengtm.outreach-draft:"
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">

const scopePrefix = (scope: DraftScope) => PREFIX + JSON.stringify([scope.server, String(scope.userId), scope.workspaceId]) + ":"
const sameScope = (a: DraftScope, b: DraftScope) =>
  a.server === b.server && String(a.userId) === String(b.userId) && a.workspaceId === b.workspaceId

function validStep(step: unknown): step is SeqStep {
  const value = step as SeqStep
  return !!value && typeof value.subject === "string" && typeof value.body_html === "string" &&
    typeof value.step_number === "number" && typeof value.delay_hours === "number"
}

function parseDraft(raw: string | null): LocalDraft | null {
  if (!raw) return null
  try {
    const draft = JSON.parse(raw) as LocalDraft
    if (draft?.v !== 1 || typeof draft.sequenceId !== "string" || typeof draft.savedAt !== "number" ||
        !(draft.baseUpdatedAt === null || typeof draft.baseUpdatedAt === "string") ||
        !draft.scope || typeof draft.scope.server !== "string" || typeof draft.scope.workspaceId !== "string" ||
        !Array.isArray(draft.steps) || !draft.steps.every(validStep) ||
        !Array.isArray(draft.baseSteps) || !draft.baseSteps.every(validStep)) return null
    return draft
  } catch { return null }
}

export class DraftStore {
  private storage: DraftStorage
  constructor(storage: DraftStorage) { this.storage = storage }

  private keys(prefix: string): string[] {
    const found: string[] = []
    for (let index = 0; index < this.storage.length; index++) {
      const key = this.storage.key(index)
      if (key?.startsWith(prefix)) found.push(key)
    }
    return found
  }

  /** The stored draft for this record, only if it belongs to exactly this server, account and workspace. */
  load(scope: DraftScope, sequenceId: string): LocalDraft | null {
    try {
      const draft = parseDraft(this.storage.getItem(scopePrefix(scope) + sequenceId))
      return draft && sameScope(draft.scope, scope) && draft.sequenceId === sequenceId ? draft : null
    } catch { return null }
  }

  list(scope: DraftScope): LocalDraft[] {
    try {
      return this.keys(scopePrefix(scope)).map((key) => parseDraft(this.storage.getItem(key)))
        .filter((draft): draft is LocalDraft => !!draft && sameScope(draft.scope, scope))
    } catch { return [] }
  }

  /** False when the draft could not be stored (too large, storage full or blocked). */
  save(draft: LocalDraft): boolean {
    const raw = JSON.stringify(draft)
    if (new TextEncoder().encode(raw).byteLength > DRAFT_LIMITS.maxDraftBytes) return false
    const key = scopePrefix(draft.scope) + draft.sequenceId
    try {
      // Bound what the device holds: the least recently edited drafts go first.
      const others = this.keys(PREFIX).filter((other) => other !== key)
        .map((other) => ({ key: other, savedAt: parseDraft(this.storage.getItem(other))?.savedAt ?? 0 }))
        .sort((a, b) => b.savedAt - a.savedAt)
      // Never evict another unsaved draft for a write that might fail.
      this.storage.setItem(key, raw)
      for (const stale of others.slice(DRAFT_LIMITS.maxDrafts - 1)) this.storage.removeItem(stale.key)
      return true
    } catch { return false }
  }

  remove(scope: DraftScope, sequenceId: string): void {
    try { this.storage.removeItem(scopePrefix(scope) + sequenceId) } catch { /* nothing stored */ }
  }

  /** A pending save or discard in this tab must leave another tab's edits intact. */
  removeIfUnchanged(snapshot: LocalDraft): void {
    const key = scopePrefix(snapshot.scope) + snapshot.sequenceId
    try {
      if (this.storage.getItem(key) === JSON.stringify(snapshot)) this.storage.removeItem(key)
    } catch { /* Storage is unavailable. Leave the draft alone. */ }
  }

  /** Remove this account's drafts on a server (sign-out), or every account's when no user is given. */
  clear(server: string, userId?: number | string): number {
    try {
      const prefix = userId === undefined
        ? PREFIX + JSON.stringify([server]).slice(0, -1) + ","
        : PREFIX + JSON.stringify([server, String(userId)]).slice(0, -1) + ","
      const keys = this.keys(prefix)
      for (const key of keys) this.storage.removeItem(key)
      return keys.length
    } catch { return 0 }
  }

  count(server: string, userId: number | string): number {
    try { return this.keys(PREFIX + JSON.stringify([server, String(userId)]).slice(0, -1) + ",").length } catch { return 0 }
  }
}

// ── Reconciliation ────────────────────────────────────────────────────────

export type ServerState = { kind: "found"; sequence: ServerSequence } | { kind: "missing" }

export type Reconciliation =
  /** Stored for another server, account or workspace: never applied. */
  | { kind: "identity-mismatch" }
  /** The sequence no longer exists. */
  | { kind: "missing" }
  /** The sequence left draft status (activated, paused): its steps are no longer editable. */
  | { kind: "locked"; server: ServerSequence }
  /** The server already holds these steps: nothing to save. */
  | { kind: "unchanged"; server: ServerSequence }
  /** Saving against this revision overwrites nobody's work. */
  | { kind: "ready"; baseUpdatedAt: string | null }
  /** Someone changed the steps since these edits started. */
  | { kind: "conflict"; server: ServerSequence }

export function reconcileDraft(draft: LocalDraft, identity: DraftScope, server: ServerState): Reconciliation {
  if (!sameScope(draft.scope, identity)) return { kind: "identity-mismatch" }
  if (server.kind === "missing") return { kind: "missing" }
  const current = server.sequence
  if (current.status !== "draft") return { kind: "locked", server: current }
  if (sameSteps(toStoredSteps(draft.steps, draft.baseSteps), current.steps)) return { kind: "unchanged", server: current }
  if (current.updated_at === draft.baseUpdatedAt) return { kind: "ready", baseUpdatedAt: current.updated_at }
  // The revision moved but the steps are still the ones these edits started
  // from (for example only the consent basis was set), so no text is lost.
  if (sameSteps(current.steps, draft.baseSteps)) return { kind: "ready", baseUpdatedAt: current.updated_at }
  return { kind: "conflict", server: current }
}

// ── Saving ────────────────────────────────────────────────────────────────

export interface SaveDeps {
  /** Who the server says is signed in, and the workspace requests go to. */
  identity(): Promise<DraftScope>
  workspaceId(): string | null
  /** The sequence as the server holds it now. */
  current(sequenceId: string): Promise<ServerState>
  /** PUT the steps against a revision. Resolves false on 409. */
  put(sequenceId: string, baseUpdatedAt: string | null, steps: SeqStep[]): Promise<boolean>
}

export type SaveOutcome =
  | { kind: "saved" }
  | Exclude<Reconciliation, { kind: "ready" }>

/**
 * Save local edits, from the user's action only. `reviewed` is the server
 * revision the user saw in the conflict view and chose to replace; a conflict
 * with any other revision is shown again rather than overwritten.
 */
export async function saveDraft(deps: SaveDeps, draft: LocalDraft, reviewed?: string | null): Promise<SaveOutcome> {
  const identity = await deps.identity()
  if (!sameScope(identity, draft.scope)) return { kind: "identity-mismatch" }
  for (let attempt = 0; ; attempt++) {
    if (deps.workspaceId() !== draft.scope.workspaceId) return { kind: "identity-mismatch" }
    const server = await deps.current(draft.sequenceId)
    if (deps.workspaceId() !== draft.scope.workspaceId) return { kind: "identity-mismatch" }
    const outcome = reconcileDraft(draft, identity, server)
    // One automatic retry is safe if only unrelated metadata moved. After
    // another rejection show the latest state without attempting a third PUT.
    if (attempt === 2 && outcome.kind === "ready" && server.kind === "found") {
      return { kind: "conflict", server: server.sequence }
    }
    let base: string | null
    if (outcome.kind === "ready") base = outcome.baseUpdatedAt
    else if (outcome.kind === "conflict" && reviewed !== undefined && outcome.server.updated_at === reviewed) base = reviewed
    else return outcome
    if (await deps.put(draft.sequenceId, base, toStoredSteps(draft.steps, draft.baseSteps))) return { kind: "saved" }
    reviewed = undefined
  }
}
