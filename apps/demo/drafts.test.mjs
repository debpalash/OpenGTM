import assert from 'node:assert/strict'
import test from 'node:test'
import { drafts } from './drafts.mjs'

const step = { step_number: 0, delay_hours: 0, subject: 'Introduction', body_html: 'Hi {{name}},\nCan we compare notes?' }
const payload = { name: 'Partner operations', consent_basis: '', steps: [step, { ...step, step_number: 1, delay_hours: 72 }] }

function session() {
  const kv = new Map()
  return (method, path = '', body) => drafts({
    method, url: new URL(`/api/outreach/sequences${path}`, 'https://demo.invalid'), body,
    workspaceId: 'workspace', kv: { get: key => structuredClone(kv.get(key)), put: (key, data) => kv.set(key, structuredClone(data)) },
  })
}

test('plain text round-trips, edits replace the same draft, and another session sees nothing', async () => {
  const request = session()
  const created = request('POST', '', payload)
  assert.equal(created.status, 201)
  const { id } = await created.json()
  const path = `/${id}`
  const initial = await request('GET', path).json()
  assert.equal(initial.status, 'draft')
  assert.deepEqual(initial.steps, payload.steps)
  assert.equal(session()('GET', path).status, 404)
  assert.equal(session()('PUT', path, payload).status, 404)
  const revised = { ...payload, name: 'Revised', steps: [{ ...step, body_html: 'Revised body' }] }
  assert.equal(request('PUT', path, revised).status, 200)
  const saved = await request('GET', path).json()
  assert.deepEqual(saved.steps, revised.steps)
  assert.equal(saved.name, revised.name)
  assert.deepEqual(await request('GET').json(), { sequences: [saved], saves_remaining: 23 })
})

test('rejects markup, links, email addresses and hidden control characters in every text field', async () => {
  const request = session()
  for (const value of ['<script>alert(1)</script>', 'javascript:alert(1)', 'https://example.org', 'example.org',
    '//somewhere', 'test＠example', 'a@b.com', '[click](/path)', 'a\u0000b', 'data:text/html', 'www。example', '&lt;img&gt;']) {
    for (const body of [{ ...payload, name: value }, { ...payload, steps: [{ ...step, subject: value }] },
      { ...payload, steps: [{ ...step, body_html: value }] }]) {
      assert.equal(request('POST', '', body).status, 400, value)
    }
  }
  assert.deepEqual((await request('GET').json()).sequences, [])
})

test('rejects extra properties, malformed and oversized steps, and send actions without changing the draft', async () => {
  const request = session()
  const { id } = await request('POST', '', payload).json()
  const path = `/${id}`
  for (const change of [{ name: ' ' }, { name: 'a'.repeat(121) }, { status: 'active' }, { lead_ids: [1] }, { consent_basis: 'opt_in' },
    { steps: [] }, { steps: [null] }, { steps: Array.from({ length: 6 }, (_, step_number) => ({ ...step, step_number })) },
    ...[{ to: 'someone' }, { subject: 'a'.repeat(161) }, { body_html: 'a'.repeat(1901) }, { step_number: 1 }, { delay_hours: 1 }]
      .map(fields => ({ steps: [{ ...step, ...fields }] })),
    ...[-1, 1.5, '12', 8761].map(delay_hours => ({ steps: [step, { ...step, step_number: 1, delay_hours }] }))]) {
    assert.equal(request('PUT', path, { ...payload, ...change }).status, 400)
  }
  for (const action of ['/start', '/execute', '/enroll', '/pause', '/sends', '/draft', '?status=active']) {
    assert.equal(request('POST', path + action, payload), undefined)
  }
  assert.equal(request('DELETE', path), undefined)
  assert.deepEqual((await request('GET', path).json()).steps, payload.steps)
})

test('limits drafts and total writes without losing existing work', async () => {
  const request = session()
  for (let i = 0; i < 5; i++) assert.equal(request('POST', '', payload).status, 201)
  assert.equal(request('POST', '', payload).status, 409)
  const { sequences } = await request('GET').json()
  assert.equal(new Set(sequences.map(row => row.id)).size, 5)
  const path = `/${sequences[0].id}`
  for (let i = 0; i < 20; i++) assert.equal(request('PUT', path, { ...payload, name: `Revision ${i}` }).status, 200)
  assert.equal(request('PUT', path, payload).status, 429)
  assert.equal((await request('GET', path).json()).name, 'Revision 19')
})
