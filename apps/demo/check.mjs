// Verify one short-lived visit without submitting any user content.
import assert from 'node:assert/strict'

const base = new URL(process.argv[2]).origin
const endpoint = `${base}/demo/session`
const start = await fetch(endpoint, { method: 'POST', headers: { Origin: base }, redirect: 'error' })
assert.equal(start.status, 200, 'Could not open a session')
const { workspaceId, expiresAt, serverTime } = await start.json()
const cookie = start.headers.get('set-cookie')
assert.ok(cookie && /HttpOnly/i.test(cookie) && /Secure/i.test(cookie) && /SameSite=Strict/i.test(cookie), 'Missing session cookie protections')
const headers = { Cookie: cookie.split(';')[0], Authorization: `Bearer ${workspaceId}`, 'X-Workspace-Id': workspaceId, Origin: base }
try {
  assert.ok(expiresAt - serverTime > 3590000 && expiresAt - serverTime <= 3600000, 'Expected one hour')
  const resume = await fetch(endpoint, { method: 'POST', headers })
  assert.equal((await resume.json()).expiresAt, expiresAt, 'Session extended on refresh')
  const records = await fetch(`${base}/api/records/company?limit=1`, { headers })
  assert.equal(records.status, 200)
  assert.match(records.headers.get('cache-control'), /no-store/)
  const { total, records: rows } = await records.json()
  assert.equal(total, 100)
  assert.equal(rows[0].fields.domain, 'amazon.com')
  const book = await fetch(`${base}/api/workbooks/global-100?search=apple.com`, { headers })
  assert.ok((await book.json()).rows.some(row => row.data.domain === 'apple.com'))
  const drafts = await fetch(`${base}/api/outreach/sequences`, { headers })
  assert.deepEqual((await drafts.json()).sequences, [])
  const settings = await fetch(`${base}/api/settings/providers`, { headers })
  assert.equal(settings.status, 403)
} finally {
  const end = await fetch(endpoint, { method: 'DELETE', headers })
  assert.equal(end.status, 204)
}
assert.equal((await fetch(`${base}/auth/me`, { headers })).status, 401, 'Ended session still valid')
console.log('One-hour session, resume, Global 100, workbook, draft isolation, denied providers and revocation passed.')
