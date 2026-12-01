import { spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { distro } from './engine.mjs'

// Compose env-file values: the last assignment wins, single quotes are literal, and
// unquoted values end at an inline comment. `expanded` lists the names whose value
// Compose would interpolate, because this parser does not.
export function parseEnv(text) {
  const values = {}, expanded = new Set()
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!match) continue
    let [, name, value] = match
    const quoted = /^(['"])((?:\\.|(?!\1).)*)\1\s*(?:#.*)?$/.exec(value)
    if (quoted?.[1] === "'") value = quoted[2]
    else if (quoted) value = quoted[2].replace(/\\(["\\$])/g, '$1')
    else value = value.replace(/\s+#.*$/, '').trim()
    values[name] = value
    if (quoted?.[1] !== "'" && value.includes('$')) expanded.add(name)
    else expanded.delete(name)
  }
  return { values, expanded }
}

// The keys a server needs to read its own saved secrets: SECRET_KEY always, and
// SECRETS_MASTER_KEY when the operator set one.
export function serverKeys(text) {
  const { values, expanded } = parseEnv(text)
  const provider = (values.SECRETS_PROVIDER || '').trim().toLowerCase()
  if (provider && provider !== 'local') throw new Error('This server encrypts its secrets with SECRETS_PROVIDER=' + provider + '. The local engine can only read secrets encrypted by the local provider.')
  if ((values.YUPCHA_APP_DB_ROLE || 'yupcha_app') !== 'yupcha_app') throw new Error('This server uses a custom YUPCHA_APP_DB_ROLE, which the local engine does not support.')
  const secret = values.SECRET_KEY || '', master = (values.SECRETS_MASTER_KEY || '').trim()
  if (Buffer.byteLength(secret) < 32) throw new Error('The env file has no SECRET_KEY of at least 32 bytes. Use the .env of the server that produced the backup.')
  for (const name of ['SECRET_KEY', 'SECRETS_MASTER_KEY']) {
    if (expanded.has(name)) throw new Error(name + ' refers to another variable. Write its literal value in single quotes in a copy of the env file.')
  }
  return { secret, master }
}

function engine(action) {
  const exe = join(process.env.SystemRoot || 'C:/Windows', 'System32', 'wsl.exe')
  return spawn(exe, ['-d', distro, '-u', 'root', '--exec', '/usr/local/bin/python',
    '/opt/opengtm/maintenance.py', action], { stdio: 'pipe', windowsHide: true })
}

// Stage a Compose server's `pg_dump -Fc` archive as a new local workspace. The
// engine restores it, checks its schema version and keeps the server's keys.
export async function importServer(dumpFile, envFile, start = engine) {
  const keys = serverKeys(await readFile(envFile, 'utf8'))
  const input = await open(dumpFile, 'r')
  const magic = Buffer.alloc(5)
  try { await input.read(magic, 0, 5, 0) } finally { await input.close() }
  if (magic.toString('latin1') !== 'PGDMP') throw new Error('Expected a PostgreSQL custom-format archive (pg_dump -Fc).')
  const proc = start('import-server')
  let output = '', errors = ''
  proc.stdout.on('data', chunk => { output += chunk })
  proc.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000) })
  const done = new Promise((resolve, reject) => {
    proc.on('error', reject)
    proc.on('close', code => code === 0 ? resolve() : reject(new Error(errors.trim() || 'Engine import failed (' + code + ')')))
  })
  proc.stdin.on('error', () => {})
  proc.stdin.write(JSON.stringify(keys) + '\n')
  // The engine's own message explains a refusal better than the broken pipe it causes.
  const [result, transfer] = await Promise.allSettled([done, pipeline(createReadStream(dumpFile), proc.stdin)])
  if (result.status === 'rejected') throw result.reason
  if (transfer.status === 'rejected') throw transfer.reason
  return JSON.parse(output)
}
