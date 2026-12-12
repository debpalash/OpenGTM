import { expect, test } from "bun:test"
import type { Provider } from "../src/features/settings/provider-client"
import { applyProviderSave, reconcileProviderDraft } from "../src/features/settings/provider-draft"

const local: Provider = {
  id: "custom_openai",
  name: "Local",
  icon: "",
  configured: false,
  api_key_masked: "",
  base_url: "",
  model: "",
  default_model: "",
  docs_url: "",
  free_tier: "",
  is_default: false,
  openai_compatible: true
}

const url = "http://localhost:8000/v1"
const modelDraft = { value: "small", baseline: "" }
const urlDraft = { value: url, baseline: "" }

test("a keyless local provider needs both URL and model to enable testing", () => {
  const partial = applyProviderSave(local, { model: "small", api_key: "sample" })
  expect(partial.configured).toBe(false)
  expect(partial).not.toHaveProperty("api_key")
  expect(partial.api_key_masked).toBe("••••••••")
  const ready = applyProviderSave(local, { base_url: url, model: "small" })
  expect(ready.configured).toBe(true)
  expect(applyProviderSave(ready, { base_url: "" }).configured).toBe(false)
  expect(applyProviderSave(ready, { model: "" }).configured).toBe(false)
})

test("a hosted provider still requires a key and preserves it on model changes", () => {
  const hosted = { ...local, id: "hosted", base_url: url }
  expect(applyProviderSave(hosted, { model: "small" }).configured).toBe(false)
  const ready = applyProviderSave(hosted, { api_key: "sample" })
  expect(ready.configured).toBe(true)
  expect(applyProviderSave(ready, { model: "large" })).toEqual({ ...ready, model: "large" })
})

test("checking a lost save clears a matching URL draft and refreshes an untouched model", () => {
  const saved = { ...local, base_url: url, model: "other" }
  const draft = reconcileProviderDraft(saved, { value: "", baseline: "" }, urlDraft)
  expect(draft.dirty).toBe(false)
  expect(draft.model).toEqual({ value: "other", baseline: "other" })
  expect(draft.baseUrl).toEqual({ value: url, baseline: url })
})

test("a matching model cannot settle an unsaved URL and discard uses the latest URL", () => {
  const saved = { ...local, base_url: "http://localhost:9000/v1", model: "small" }
  const draft = reconcileProviderDraft(saved, modelDraft, urlDraft)
  expect(draft.dirty).toBe(true)
  expect(draft.model).toEqual({ value: "small", baseline: "small" })
  expect(draft.baseUrl).toEqual({ value: url, baseline: saved.base_url })
})

test("checking a reset model accepts the server default", () => {
  const saved = { ...local, id: "remote", model: "standard", default_model: "standard" }
  const draft = reconcileProviderDraft(saved, { value: "", baseline: "small" }, { value: "", baseline: "" })
  expect(draft.dirty).toBe(false)
  expect(draft.model.value).toBe("standard")
})
