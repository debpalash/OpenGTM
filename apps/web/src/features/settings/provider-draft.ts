import type { Provider, ProviderUpdate } from "./provider-client"

type DraftField = { value: string; baseline: string }

// Preserve edits after an uncertain write, but refresh untouched fields and
// always discard back to the server's latest value.
function reconcileField(field: DraftField, saved: string, fallback = "") {
  const changed = field.value !== field.baseline
  const matches = (field.value || fallback) === saved
  return { value: changed && !matches ? field.value : saved, baseline: saved }
}

export function reconcileProviderDraft(
  saved: Provider,
  modelDraft: DraftField,
  baseUrlDraft: DraftField
) {
  const model = reconcileField(modelDraft, saved.model, saved.default_model)
  const baseUrl = reconcileField(baseUrlDraft, saved.base_url)
  return {
    model,
    baseUrl,
    dirty: model.value !== model.baseline || baseUrl.value !== baseUrl.baseline
  }
}

export function applyProviderSave(provider: Provider, input: ProviderUpdate): Provider {
  const model = input.model ?? provider.model
  const base_url = input.base_url ?? provider.base_url
  return {
    ...provider,
    model,
    base_url,
    configured: provider.id === "custom_openai"
      ? !!base_url && !!model
      : !!input.api_key || provider.configured,
    api_key_masked: input.api_key ? "••••••••" : provider.api_key_masked
  }
}
