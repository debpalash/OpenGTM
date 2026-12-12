import { randomId, sha256Hex } from "@/lib/insecure-context"
import { profileKey } from "@/lib/native-connection"
import { useEffect, useMemo, useRef, useState } from "react"
import { getActiveWorkspace, getToken } from "@/lib/auth"
import {
  inspectRecordImport,
  profileImport,
  type ImportProfile,
  readImportFile,
  recordImportAPI,
  fetchImportReceipt,
  ImportRequestError,
  type ImportInspection
} from "@/lib/record-import"
import type { ImportResult, RecordImport, RecordKind } from "@/lib/records"
import {
  useLeaveConfirmation,
  useLeaveGuard
} from "@/features/navigation/leave-guard-provider"
import { checkImportPlan, checkInspection, planImport, summarizeMatches } from "./preflight"
import {
  readImportDraft,
  encodeImportDraft,
  type ImportDraft
} from "./recovery"

export function useImportTask(
  kind: RecordKind,
  onImported: () => void,
  onClose: () => void
) {
  const [scope] = useState(() => ({
    workspace: getActiveWorkspace(),
    token: getToken()
  }))
  const storageKey = profileKey(`opengtm-import:${scope.workspace}:${kind}`)
  const [recovery, setRecovery] = useState(() => {
    try {
      return readImportDraft(sessionStorage.getItem(storageKey))
    } catch {
      return null
    }
  })
  const [request, setRequest] = useState<RecordImport>(() => ({
    record_type: kind,
    source: recovery?.source || "clay:prospects",
    idempotency_key: recovery?.key || randomId()
  }))
  const [rawRows, setRawRows] = useState("")
  const [filename, setFilename] = useState("")
  const [hash, setHash] = useState("")
  const [profile, setProfile] = useState<ImportProfile | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [inspection, setInspection] = useState<ImportInspection | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [step, setStep] = useState(0)
  const plan = useMemo(
    () => profile && inspection ? planImport(profile, inspection, mapping) : null,
    [profile, inspection, mapping]
  )
  const matches = useMemo(() => result ? summarizeMatches(result) : null, [result])
  const needsReview = !!(result?.preview &&
    (result.rejected || matches?.shared.length || plan?.skippedValues || plan?.markers))
  const canCommit = step === 2 && !!result?.preview && !!result.imported &&
    (!needsReview || acknowledged)
  const [phase, setPhase] = useState<
    | "ready"
    | "reading"
    | "inspecting"
    | "validating"
    | "importing"
    | "recovering"
  >("ready")
  const [elapsed, setElapsed] = useState(0)
  const [error, setError] = useState("")
  const [storageError, setStorageError] = useState("")
  const pending = useRef(false),
    alive = useRef(true)
  const leave = useLeaveConfirmation()
  const complete = step === 3,
    busy = phase !== "ready"
  const release = useLeaveGuard({
    dirty: !complete && (!!filename || !!recovery),
    busy,
    busyLabel:
      phase === "importing"
        ? "Import in progress"
        : "File validation in progress",
    message: recovery
      ? "This batch may have imported. Discarding the reminder won’t undo it. A new batch risks duplicates. Keep editing to check status with the same import key."
      : "Leaving discards your file and mapping. Keep editing to finish importing."
  })
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    if (!busy) return
    const started = Date.now()
    const timer = setInterval(
      () => setElapsed(Math.floor((Date.now() - started) / 1000)),
      1000
    )
    return () => clearInterval(timer)
  }, [busy])
  function assertScope() {
    if (scope.workspace !== getActiveWorkspace() || scope.token !== getToken())
      throw new Error(
        "Your workspace or session changed. Reopen import in the current workspace before continuing."
      )
  }
  async function perform(next: typeof phase, work: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setPhase(next)
    setElapsed(0)
    setError("")
    try {
      assertScope()
      await work()
    } catch (cause) {
      if (alive.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "The request could not be confirmed. Your selections are kept."
        )
    } finally {
      pending.current = false
      if (alive.current) setPhase("ready")
    }
  }
  function forget() {
    setRecovery(null)
    try {
      sessionStorage.removeItem(storageKey)
    } catch {
      setStorageError(
        "Browser storage is unavailable. A previous recovery reminder may remain after reload; checking it is safe."
      )
    }
  }
  async function close() {
    if (pending.current) return
    if (await leave.request("Close import")) {
      release()
      onClose()
    }
  }
  async function load(file?: File) {
    if (!file) return
    await perform("reading", async () => {
      // A rejected replacement must never leave the old file ready to import.
      setFilename("")
      setRawRows("")
      setProfile(null)
      setInspection(null)
      setResult(null)
      setRequest({
        record_type: kind,
        source: request.source,
        idempotency_key: request.idempotency_key
      })
      const text = await readImportFile(file)
      const json = file.name.toLowerCase().endsWith(".json")
      const scanned = profileImport(text, json)
      const fingerprint = await sha256Hex(text)
      if (recovery && recovery.hash !== fingerprint)
        throw new Error(
          `An earlier batch is unresolved. Reselect ${recovery.filename}, or check its batch status before starting another file.`
        )
      if (!alive.current) return
      assertScope()
      setHash(fingerprint)
      setProfile(scanned)
      setRawRows(json ? text : "")
      setFilename(file.name)
      setMapping(recovery?.mapping || {})
      setStep(0)
      setRequest({
        record_type: kind,
        source: recovery?.source || request.source,
        idempotency_key: recovery?.key || randomId(),
        ...(json ? {} : { csv: text })
      })
    })
  }
  async function inspect() {
    if (!profile) return
    await perform("inspecting", async () => {
      if (inspection) {
        setStep(1)
        return
      }
      const output = await inspectRecordImport({ ...request, mapping }, rawRows)
      if (!alive.current) return
      assertScope()
      checkInspection(profile, output)
      setInspection(output)
      setMapping(
        Object.fromEntries(
          output.columns.map((column) => [column.name, column.target])
        )
      )
      setStep(1)
    })
  }
  async function preview() {
    if (!inspection || !plan || plan.blocked) return
    await perform("validating", async () => {
      const output = await recordImportAPI(
        { ...request, mapping },
        true,
        rawRows
      )
      if (!alive.current) return
      assertScope()
      checkImportPlan(output, inspection.rows, mapping)
      setAcknowledged(false)
      setResult(output)
      setStep(2)
    })
  }
  async function commit() {
    if (!canCommit || !inspection) return
    await perform("importing", async () => {
      const draft: ImportDraft = {
        key: request.idempotency_key,
        hash,
        filename,
        source: request.source,
        mapping
      }
      setRecovery(draft)
      try {
        sessionStorage.setItem(storageKey, encodeImportDraft(draft))
        setStorageError("")
      } catch {
        setStorageError(
          "Reload recovery could not be saved in this browser. Keep this tab open until the import is confirmed."
        )
      }
      let output: ImportResult
      try {
        output = await recordImportAPI({ ...request, mapping }, false, rawRows)
        checkImportPlan(output, inspection.rows, mapping)
      } catch (cause) {
        // Refusing a retry doesn't resolve a previous attempt with a lost response.
        if (!recovery && cause instanceof ImportRequestError && cause.outcome === "refused") {
          forget()
          throw cause
        }
        throw new Error(
          `${cause instanceof Error ? cause.message : "The response was lost."} Check batch status before retrying. This batch keeps the same import key.`
        )
      }
      if (!alive.current) return
      assertScope()
      setResult(output)
      setStep(3)
      setStorageError("")
      forget()
      onImported()
    })
  }
  async function recover() {
    if (!recovery) return
    await perform("recovering", async () => {
      const output = await fetchImportReceipt(recovery.key)
      if (!alive.current) return
      assertScope()
      if (inspection) checkImportPlan(output, inspection.rows, recovery.mapping)
      setFilename(recovery.filename)
      setRequest((previous) => ({
        ...previous,
        source: recovery.source,
        idempotency_key: recovery.key
      }))
      setResult(output)
      setStep(3)
      setStorageError("")
      forget()
      onImported()
    })
  }
  async function startAnother() {
    if (pending.current || !(await leave.request("Start another batch"))) return
    forget()
    setRequest({
      record_type: kind,
      source: request.source,
      idempotency_key: randomId()
    })
    setRawRows("")
    setFilename("")
    setHash("")
    setProfile(null)
    setInspection(null)
    setResult(null)
    setMapping({})
    setStep(0)
    setError("")
  }
  return {
    request,
    filename,
    profile,
    plan,
    result,
    matches,
    needsReview,
    acknowledged,
    setAcknowledged,
    canCommit,
    mapping,
    recovery,
    step,
    busy,
    phase,
    elapsed,
    error,
    storageError,
    complete,
    locked: !!recovery,
    load,
    inspect,
    preview,
    commit,
    recover,
    close,
    startAnother,
    setSource: (source: string) => {
      if (!busy && !recovery) {
        setRequest((previous) => ({ ...previous, source }))
        setResult(null)
      }
    },
    setTarget: (name: string, target: string) => {
      if (!busy && !recovery) {
        setMapping((previous) => ({ ...previous, [name]: target }))
        setResult(null)
      }
    },
    back: () => {
      if (!busy && step > 0 && !complete) {
        setStep(step - 1)
        setError("")
      }
    }
  }
}
