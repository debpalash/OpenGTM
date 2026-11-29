import { execFile, spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

const execute = promisify(execFile)
export const distro = 'OpenGTM-Desktop'
const wsl = join(process.env.SystemRoot || 'C:/Windows', 'System32', 'wsl.exe')
const args = ['--distribution', distro, '--user', 'root', '--exec']
const control = '/opt/opengtm/engine.py'
const endpoint = 'http://127.0.0.1:43123'
let starting

async function call(argv, timeout = 30000) {
  const result = await execute(wsl, argv, { windowsHide: true, timeout, encoding: 'buffer' })
  return result.stdout.toString(result.stdout.includes(0) ? 'utf16le' : 'utf8').trim()
}

async function verifyOwner() {
  const marker = await call([...args, '/bin/cat', '/etc/opengtm-engine'])
  if (marker !== 'opengtm-desktop-v1') throw new Error('The WSL distribution name is already in use by another installation.')
}

export async function installed() {
  return (await call(['--list', '--quiet'])).split(/\r?\n/).map(s => s.trim()).includes(distro)
}

export async function provision(resources, data) {
  await mkdir(data, { recursive: true })
  const archive = join(resources, 'runtime.tar.gz')
  const manifest = JSON.parse(await readFile(join(resources, 'manifest.json'), 'utf8'))
  if (manifest.format !== 1 || manifest.arch !== process.arch) throw new Error('Unsupported local engine package.')
  if (!/^[a-f0-9]{64}$/.test(manifest.sha256) || !Number.isSafeInteger(manifest.bytes) || manifest.bytes <= 0) throw new Error('Invalid local engine manifest.')
  if (await installed()) {
    await verifyOwner()
    const current = await call([...args, '/usr/local/bin/python', '-c', "from pathlib import Path;p=Path('/opt/opengtm/.package-sha256');print(p.read_text() if p.exists() else '')"])
    if (current === manifest.sha256) return
    if (!/^\d+\.\d+\.\d+$/.test(manifest.componentVersion || '')) throw new Error('This package cannot update the existing runtime.')
    const helper = await readFile(join(resources, 'update-components.py'), 'utf8')
    const child = spawn(wsl, [...args, '/usr/local/bin/python', '-c', helper, manifest.sha256, String(manifest.bytes), manifest.componentVersion], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
    let errorText = ''
    child.stderr.on('data', bytes => { errorText = (errorText + bytes.toString()).slice(-1500) })
    const done = new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', code => code === 0 ? resolve() : reject(new Error(errorText.trim() || 'Local engine update failed.')))
    })
    const [update, transfer] = await Promise.allSettled([done, pipeline(createReadStream(archive),child.stdin)])
    if (update.status === 'rejected') throw update.reason
    if (transfer.status === 'rejected') throw transfer.reason
    return
  }
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of createReadStream(archive)) { hash.update(chunk); bytes += chunk.length }
  if (bytes !== manifest.bytes || hash.digest('hex') !== manifest.sha256) throw new Error('Local engine archive failed integrity verification.')
  const path = join(data, 'runtime', distro)
  await mkdir(path, { recursive: true })
  await call(['--import', distro, path, archive, '--version', '2'], 600000)
  await verifyOwner()
  await call([...args, '/usr/local/bin/python', '-c', "import sys;from pathlib import Path;p=Path('/opt/opengtm');(p/'.package-sha256').write_text(sys.argv[1]);(p/'.components-version').write_text(sys.argv[2])", manifest.sha256, manifest.componentVersion || '0.1.4'])
}

async function boot(resources, data) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('This local engine requires x64 Windows and WSL 2.')
  await provision(resources, data)
  if (await call([...args, control, 'status']) === 'ready') return endpoint
  const log = await open(join(data, 'engine-startup.log'), 'a', 0o600)
  let stopped
  try {
    const p = spawn(wsl, [...args, control, 'serve'], {
      stdio: ['ignore', log.fd, log.fd], detached: true, windowsHide: true
    })
    p.on('error', error => { stopped = error.message })
    p.on('exit', code => { if (code) stopped = 'Engine exited with code ' + code })
    p.unref()
  } finally { await log.close() }
  const deadline = Date.now() + 120000
  while (Date.now() < deadline && !stopped) {
    if (await call([...args, control, 'status']) === 'ready') return endpoint
    await delay(600)
  }
  throw new Error((stopped || 'Engine startup timed out') + '. See ' + join(data, 'engine-startup.log'))
}

export function startEngine(resources, data) {
  if (!starting) starting = boot(resources, data).finally(() => { starting = undefined })
  return starting
}
export async function setupLocalAdmin({ username, password, workspace_name }) {
  await verifyOwner()
  const script = await readFile(new URL('./setup.py', import.meta.url), 'utf8')
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('Local setup could not reach the engine. Reopen This computer and try again.'))
    const child = execFile(wsl, [...args, '/usr/local/bin/python', '-c', script],
      { windowsHide: true, timeout: 35000, maxBuffer: 65536 }, (error, output) => {
        if (error) return fail()
        try { resolve(JSON.parse(output)) } catch { fail() }
      })
    child.stdin.on('error', fail)
    child.stdin.end(JSON.stringify({ username, password, workspace_name }))
  })
}
export async function engineAction(action) {
  if (!['status', 'setup-token', 'stop', 'resume-restored-jobs'].includes(action)) throw new Error('Unknown engine command')
  await verifyOwner()
  if (action === 'resume-restored-jobs') return call([...args, '/usr/local/bin/python', '/opt/opengtm/maintenance.py', action])
  return call([...args, control, action], action === 'stop' ? 180000 : 30000)
}
