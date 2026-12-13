const collection = '/api/outreach/sequences'
const item = /^\/api\/outreach\/sequences\/(draft-[1-5])$/

function fields(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

// body_html is the sequence API's field name. The demo accepts only inert text,
// never HTML, addresses or links (including bare domains and URL schemes).
function text(value, limit, multiline = false) {
  if (typeof value !== 'string' || value.length > limit || !value.trim()) return false
  const normalized = value.normalize('NFKC')
  if (/[<>@\\\p{Cf}\p{Cs}]|&(?:#|lt;|gt;)/iu.test(normalized)) return false
  if (/\/\/|[.。｡][\p{L}\p{N}]|\b[a-z][a-z0-9+.-]*:(?=\S)|\]\s*\(/iu.test(normalized)) return false
  return !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(multiline ? normalized.replaceAll('\n', '') : normalized)
}

function validDraft(body) {
  return fields(body, ['name', 'steps', 'consent_basis']) && body.consent_basis === '' &&
    text(body.name, 120) && Array.isArray(body.steps) && body.steps.length >= 1 && body.steps.length <= 5 &&
    body.steps.every((step, index) => fields(step, ['step_number', 'delay_hours', 'subject', 'body_html']) &&
      step.step_number === index && Number.isInteger(step.delay_hours) && step.delay_hours >= 0 &&
      step.delay_hours <= (index === 0 ? 0 : 8760) && text(step.subject, 160) && text(step.body_html, 1900, true))
}

export function drafts({ method, url, body, workspaceId, kv }) {
  if (url.search) return
  const id = item.exec(url.pathname)?.[1]
  if (!id && url.pathname !== collection) return
  if (method !== 'GET' && method !== (id ? 'PUT' : 'POST')) return
  const state = kv.get('drafts') ?? { sequences: [], saves: 0 }
  const { sequences } = state
  const existing = id && sequences.find(row => row.id === id)
  if (id && !existing) return Response.json({ detail: 'Draft not found.' }, { status: 404 })
  if (method === 'GET') return Response.json(existing || { sequences, saves_remaining: 25 - state.saves })
  if (!validDraft(body)) {
    return Response.json({ detail: 'Use plain text without links, email addresses or markup. Include a name and 1–5 complete steps.' }, { status: 400 })
  }
  if (!existing && sequences.length >= 5) {
    return Response.json({ detail: 'This session already has five drafts. Open an existing draft to edit it.' }, { status: 409 })
  }
  if (state.saves >= 25) return Response.json({ detail: 'This demo session has used all 25 saves.' }, { status: 429 })
  const now = new Date().toISOString()
  const draft = existing || {
    id: `draft-${sequences.length + 1}`, workspace_id: workspaceId, status: 'draft', created_at: now, consent_basis: '',
  }
  draft.name = body.name.trim()
  draft.steps = body.steps
  draft.updated_at = now
  if (!existing) sequences.unshift(draft)
  state.saves++
  kv.put('drafts', state)
  return Response.json({ id: draft.id, name: draft.name, status: draft.status }, { status: existing ? 200 : 201 })
}
