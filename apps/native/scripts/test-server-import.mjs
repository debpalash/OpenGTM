import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { importServer, parseEnv, serverKeys } from '../desktop/server-import.mjs'

const secret = 'a'.repeat(96)

test('read env files the way Compose does', () => {
  const { values, expanded } = parseEnv([
    '# comment', 'SECRET_KEY=placeholder', 'export SECRET_KEY=' + secret + '  # generated',
    `SINGLE='lit $HOME # kept'`, 'DOUBLE="a \\"b\\" \\$c" # note', 'EMPTY=', 'REF=${SECRET_KEY}', 'not an assignment',
  ].join('\r\n'))
  assert.deepEqual(values, { SECRET_KEY: secret, SINGLE: 'lit $HOME # kept', DOUBLE: 'a "b" $c', EMPTY: '', REF: '${SECRET_KEY}' })
  assert.deepEqual([...expanded], ['DOUBLE', 'REF'])
})

test('take the keys that keep saved secrets readable', () => {
  assert.deepEqual(serverKeys('SECRET_KEY=' + secret), { secret, master: '' })
  assert.deepEqual(serverKeys(`SECRET_KEY=${secret}\nSECRETS_PROVIDER=local\nSECRETS_MASTER_KEY= fernet-key \n`), { secret, master: 'fernet-key' })
  assert.throws(() => serverKeys('SECRET_KEY=short'), /at least 32 bytes/)
  assert.throws(() => serverKeys('POSTGRES_USER=yupcha'), /at least 32 bytes/)
  assert.throws(() => serverKeys(`SECRET_KEY=${secret}\nSECRETS_PROVIDER=vault_transit`), /vault_transit/)
  assert.throws(() => serverKeys(`SECRET_KEY=${secret}\nYUPCHA_APP_DB_ROLE=tenant_app`), /YUPCHA_APP_DB_ROLE/)
  assert.throws(() => serverKeys('SECRET_KEY=${VAULT_VALUE}-' + secret), /literal value/)
})

function engine({ code = 0, reply = '', message = '', closeEarly = false } = {}) {
  const proc = new EventEmitter()
  const chunks = []
  proc.stdin = new PassThrough()
  proc.stdout = new PassThrough()
  proc.stderr = new PassThrough()
  const finish = () => {
    proc.stderr.end(message)
    proc.stdout.end(reply)
    setImmediate(() => proc.emit('close', code))
  }
  if (closeEarly) setImmediate(() => { proc.stdin.destroy(new Error('EPIPE')); finish() })
  else proc.stdin.on('data', chunk => chunks.push(chunk)).on('end', finish)
  proc.received = () => Buffer.concat(chunks)
  return proc
}

test('send the keys, then the archive, and report what the engine staged', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'opengtm-import-'))
  try {
    const archive = Buffer.concat([Buffer.from('PGDMP'), Buffer.alloc(300000, 7)])
    const dump = join(dir, 'server.dump'), env = join(dir, 'env'), text = join(dir, 'plain.sql')
    await Promise.all([writeFile(dump, archive), writeFile(env, 'SECRET_KEY=' + secret + '\n'), writeFile(text, '-- PostgreSQL database dump')])
    const staged = { schema: { server: 6, desktop: 7 }, tables: { users: '1' } }
    let proc, action
    assert.deepEqual(await importServer(dump, env, a => { action = a; return proc = engine({ reply: JSON.stringify(staged) }) }), staged)
    assert.equal(action, 'import-server')
    const received = proc.received(), line = received.indexOf(10)
    assert.deepEqual(JSON.parse(received.subarray(0, line)), { secret, master: '' })
    assert.deepEqual(received.subarray(line + 1), archive)

    // A refusal closes the pipe mid-transfer. The engine's reason is what the user needs.
    await assert.rejects(importServer(dump, env, () => engine({ code: 1, closeEarly: true, message: 'Import needs a newly provisioned engine with no user data.\n' })), /newly provisioned engine/)
    await assert.rejects(importServer(dump, env, () => engine({ code: 3 })), /Engine import failed \(3\)/)
    let started = false
    await assert.rejects(importServer(text, env, () => { started = true }), /custom-format archive/)
    await assert.rejects(importServer(dump, text, () => { started = true }), /SECRET_KEY/)
    assert.equal(started, false)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
