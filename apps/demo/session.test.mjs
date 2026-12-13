import assert from 'node:assert/strict'
import test from 'node:test'
import { authorize, readBody, sessionSeconds } from './session.mjs'

test('configuration cannot grant more than an hour or disable expiry', () => {
  for (const value of [undefined, 'NaN', '-5', '0', '3600', '3601', '86400', 'Infinity']) {
    assert.equal(sessionSeconds(value), 3600)
  }
  assert.equal(sessionSeconds('10'), 10)
})

test('a stale tab cannot use a different browser workspace even when the cookie changes', () => {
  const headers = new Headers({ Authorization: 'Bearer original', 'X-Workspace-Id': 'original' })
  assert.ok(authorize(headers, 'original'))
  assert.equal(authorize(headers, 'new'), false)
  headers.set('Authorization', 'Bearer new')
  assert.equal(authorize(headers, 'new'), false)
  assert.equal(authorize(headers, 'original'), false)
  assert.equal(authorize(new Headers(), 'original'), false)
})

test('only JSON objects can be used for a draft mutation', async () => {
  const decode = (body, type = 'application/json') => readBody(new Request('https://test.invalid/', {
    method: 'POST', headers: { 'Content-Type': type }, body,
  }))
  for (const body of ['not JSON', 'null', '[]', '1', '"text"']) assert.equal((await decode(body)).status, 400)
  assert.equal((await decode('{}', 'text/plain')).status, 415)
  assert.deepEqual(await decode('{"name":"Brief"}', 'application/json; charset=UTF-8'), { name: 'Brief' })
})
