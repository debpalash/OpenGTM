// Drives a disposable local engine through the Windows backend with a real WSL 2: archive verification,
// import, first start, setup, agent access, stop, warm start, encrypted backup, refused restores, restore
// onto a newly imported engine, resuming restored jobs and a package update. It prints the measurements as JSON.
//
//   node scripts/smoke-local-engine-wsl.mjs [ENGINE_PACKAGE_DIRECTORY] [NEWER_ENGINE_PACKAGE_DIRECTORY]
//
// It imports its own WSL distribution into a temporary directory and unregisters it afterwards. It never
// names OpenGTM-Desktop. Every WSL 2 distribution shares one network namespace, so the engine's ports are
// free only when no other engine runs on this computer. Set OPENGTM_SMOKE_PRIVATE_NETWORK=1 on a workstation
// with a running engine: the disposable distribution then runs every Python process, and so the whole engine,
// in its own network namespace, and the API is reached from inside it.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'

if (process.platform !== 'win32') throw new Error('This smoke test needs Windows and WSL 2.')
process.env.OPENGTM_ENGINE_WSL_DISTRIBUTION ||= 'OpenGTM-Smoke-' + process.pid
process.env.OPENGTM_ENGINE_BACKEND = 'wsl'
const name = process.env.OPENGTM_ENGINE_WSL_DISTRIBUTION
if (!/^OpenGTM-Smoke-[A-Za-z0-9-]+$/.test(name)) throw new Error('Refusing to run against a distribution that is not named OpenGTM-Smoke-*.')

const { engineAction, mcpProcess, provision, setupLocalAdmin, startEngine } = await import('../desktop/engine.mjs')
const { backup, restore } = await import('../desktop/backup.mjs')

const resources = resolve(process.argv[2] || fileURLToPath(new URL('../engine/dist/', import.meta.url)))
const newer = process.argv[3] && resolve(process.argv[3])
const isolated = process.env.OPENGTM_SMOKE_PRIVATE_NETWORK === '1'
const endpoint = 'http://127.0.0.1:43123'
const state = '/var/lib/opengtm-desktop'
const exe = join(process.env.SystemRoot || 'C:/Windows', 'System32', 'wsl.exe')
const run = promisify(execFile)
const wsl = async (...argv) => (await run(exe, argv, { env: { ...process.env, WSL_UTF8: '1' }, windowsHide: true, maxBuffer: 1 << 24 })).stdout.trim()
const inside = (...argv) => wsl('--distribution', name, '--user', 'root', '--exec', ...argv)
const registered = async () => (await wsl('--list', '--quiet').catch(error => error.stdout || '')).split(/\r?\n/).map(line => line.trim()).includes(name)
const exists = path => inside('/usr/bin/test', '-e', path).then(() => true, () => false)
const seconds = async task => { const from = performance.now(); await task(); return Math.round((performance.now() - from) / 100) / 10 }
const step = text => console.error('• ' + text)
const measured = { host: process.platform + '/' + process.arch, distribution: name, privateNetwork: isolated }

// Runs a program inside the distribution with text on standard input and returns its output.
function piped(argv, input) {
  return new Promise((done, fail) => {
    const child = spawn(exe, ['--distribution', name, '--user', 'root', '--exec', ...argv], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', fail)
    child.on('close', code => code === 0 ? done(out.trim()) : fail(new Error(argv[0] + ' exited ' + code + ': ' + err.trim())))
    child.stdin.on('error', () => {})
    child.stdin.end(input.replace(/\r\n/g, '\n'))
  })
}

// Moves the distribution's Python behind a launcher that enters one private network namespace.
// engine.py and every command of the Windows backend that uses the network start through that Python.
const privateNetwork = `set -eu
test -e /usr/local/bin/python.real || mv /usr/local/bin/python /usr/local/bin/python.real
cat > /usr/local/bin/opengtm-smoke-loopback.py <<'PY'
import fcntl, socket, struct
with socket.socket() as s:
    flags = struct.unpack("16sH14s", fcntl.ioctl(s, 0x8913, struct.pack("16sH14s", b"lo", 0, b"")))[1]
    fcntl.ioctl(s, 0x8914, struct.pack("16sH14s", b"lo", flags | 1, b""))
PY
cat > /usr/local/bin/python <<'SH'
#!/bin/sh
# Smoke test fixture. A failure here must never fall back to the shared network namespace.
ns=/run/opengtm-smoke-netns
if ! [ -e "$ns" ]; then
  : > "$ns"
  unshare --net="$ns" /usr/local/bin/python.real /usr/local/bin/opengtm-smoke-loopback.py || exit 97
fi
exec nsenter --net="$ns" /usr/local/bin/python.real "$@"
SH
chmod 755 /usr/local/bin/python
`
async function isolate() {
  if (!isolated) return
  await piped(['/bin/sh', '-s'], privateNetwork)
  const shared = await inside('/bin/readlink', '/proc/self/ns/net')
  const own = await inside('/usr/local/bin/python', '-c', 'import os; print(os.readlink("/proc/self/ns/net"))')
  assert.match(own, /^net:\[\d+\]$/)
  assert.notEqual(own, shared, 'The disposable engine would share the network namespace of other distributions')
  measured.networkNamespace = own
}

const request = `import http.client, json, sys
r = json.load(sys.stdin)
c = http.client.HTTPConnection("127.0.0.1", 43123, timeout=60)
c.request(r["method"], r["path"], r.get("body"), r["headers"])
x = c.getresponse()
print(json.dumps({"status": x.status, "text": x.read().decode()}))
`
async function api(path, { body, token, workspace, method } = {}) {
  const call = { method: method || (body ? 'POST' : 'GET'), path, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(workspace ? { 'X-Workspace-Id': workspace } : {}) } }
  let status, text
  if (isolated) ({ status, text } = JSON.parse(await piped(['/usr/local/bin/python', '-c', request.replace(/\r\n/g, '\n')], JSON.stringify(call))))
  else {
    const response = await fetch(endpoint + path, { method: call.method, body: call.body, headers: call.headers, signal: AbortSignal.timeout(60000) })
    status = response.status
    text = await response.text()
  }
  assert.ok(status >= 200 && status < 300, path + ' returned HTTP ' + status + ' ' + text.slice(0, 200))
  return JSON.parse(text)
}
// Windows reaches a WSL 2 listener on its own loopback address. A private namespace has no such path.
const answers = () => isolated ? api('/healthz').then(() => true, () => false)
  : fetch(endpoint + '/healthz', { signal: AbortSignal.timeout(3000) }).then(response => response.ok, () => false)

async function cleanup() {
  if (await registered()) {
    await engineAction('stop').catch(() => {})
    await wsl('--unregister', name).catch(error => console.error('Could not unregister ' + name + ': ' + error.message))
  }
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 })
}

if (await registered()) throw new Error('WSL distribution ' + name + ' already exists.')
if (!isolated && await answers()) throw new Error('Another engine answers on ' + endpoint + '. Set OPENGTM_SMOKE_PRIVATE_NETWORK=1 to run beside it.')
const work = await mkdtemp(join(process.env.OPENGTM_SMOKE_WORK || tmpdir(), 'opengtm-engine-smoke-'))
measured.work = work
try {
  const manifest = JSON.parse(await readFile(join(resources, 'manifest.json'), 'utf8'))
  measured.archiveBytes = manifest.bytes
  measured.package = manifest.sha256.slice(0, 16) + ' components ' + manifest.componentVersion
  const disk = join(work, 'runtime', name)

  step('an archive that does not match its manifest is not imported')
  const tampered = join(work, 'tampered')
  await mkdir(tampered)
  await copyFile(join(resources, 'manifest.json'), join(tampered, 'manifest.json'))
  await writeFile(join(tampered, 'runtime.tar.gz'), 'not the archive')
  await assert.rejects(provision(tampered, work), /failed integrity verification/)
  assert.equal(await registered(), false)

  step('import the verified archive as a WSL 2 distribution')
  measured.importSeconds = await seconds(() => provision(resources, work))
  assert.match((await wsl('--list', '--verbose')).split(/\r?\n/).find(line => line.includes(name)).trim(), /\s2$/)
  assert.match(await inside('/bin/uname', '-r'), /WSL2/)
  assert.equal(await inside('/bin/cat', '/opt/opengtm/.package-sha256'), manifest.sha256)
  measured.diskBytes = (await stat(join(disk, 'ext4.vhdx'))).size
  // A second provision of the same package changes nothing.
  await provision(resources, work)
  await isolate()

  step('first start')
  assert.equal(await engineAction('status'), 'stopped')
  measured.firstStartSeconds = await seconds(async () => assert.equal(await startEngine(resources, work), endpoint))
  assert.equal(await engineAction('status'), 'ready')
  assert.equal((await api('/healthz')).status, 'ok')
  assert.match(await engineAction('setup-token'), /^[a-f0-9]{64}$/)
  assert.ok((await stat(join(work, 'engine-startup.log'))).isFile())

  step('administrator setup, a record and agent access')
  const setup = await setupLocalAdmin({ username: 'smoke-admin', password: randomBytes(20).toString('hex'), workspace_name: 'Engine smoke' })
  assert.ok(setup.status >= 200 && setup.status < 300, 'setup returned ' + JSON.stringify(setup))
  const token = setup.body.access_token
  const workspace = (await api('/api/workspaces', { token })).workspaces[0].id
  const auth = { token, workspace }
  const record = await api('/api/records/company', { ...auth, body: { company: { name: 'Smoke Example', domain: 'smoke.example', industry: 'Office furniture' } } })
  const company = record.id || record.company_id
  const readCompany = async () => assert.equal((await api('/api/records/company/' + company, auth)).fields.domain, 'smoke.example')
  await readCompany()
  const grant = await api('/api/mcp/tokens', { ...auth, body: { name: 'Engine smoke', capabilities: ['records:read'] } })
  const mcp = await mcpProcess()
  const reply = new Promise((done, fail) => {
    let text = ''
    mcp.stdout.on('data', chunk => { text += chunk })
    mcp.on('error', fail)
    mcp.on('close', code => code === 0 ? done(text) : fail(new Error('Local MCP exited with status ' + code)))
  })
  mcp.stdin.end(grant.token + '\n' + JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_company', arguments: { company_id: company } } }) + '\n')
  assert.equal(JSON.parse(JSON.parse(await reply).result.content[0].text).fields.domain, 'smoke.example')

  step('stop, then start again with the same workspace')
  measured.stopSeconds = await seconds(() => engineAction('stop'))
  assert.equal(await engineAction('status'), 'stopped')
  assert.equal(await answers(), false)
  await assert.rejects(engineAction('setup-token'))
  measured.warmStartSeconds = await seconds(() => startEngine(resources, work))
  await readCompany()

  step('encrypted backup of the stopped engine')
  const file = join(work, 'workspace.ogtm'), passphrase = randomBytes(12).toString('hex')
  await assert.rejects(backup(join(work, 'running.ogtm'), passphrase), /Engine maintenance failed/)
  assert.equal(existsSync(join(work, 'running.ogtm')), false)
  await engineAction('stop')
  await backup(file, passphrase)
  measured.backupBytes = (await stat(file)).size
  const head = Buffer.alloc(8), handle = await open(file, 'r')
  try { await handle.read(head, 0, 8, 0) } finally { await handle.close() }
  assert.equal(head.toString('latin1'), 'OGTMBK01')

  step('restore refuses a wrong passphrase and an engine that has data')
  await assert.rejects(restore(file, 'not the passphrase'))
  await assert.rejects(restore(file, passphrase), /Engine maintenance failed/)
  assert.equal(await exists(state + '/restore-pending'), false)

  step('restore onto a newly imported engine, with jobs paused')
  await wsl('--unregister', name)
  await rm(join(work, 'runtime'), { recursive: true, force: true })
  await provision(resources, work)
  await isolate()
  await assert.rejects(restore(file, 'not the passphrase'))
  assert.equal(await exists(state + '/restore-pending'), false)
  await restore(file, passphrase)
  assert.equal(await exists(state + '/restore-pending'), true)
  await startEngine(resources, work)
  await readCompany()
  assert.equal(await exists(state + '/jobs-paused'), true)
  assert.equal(await exists(state + '/worker.log'), false)

  step('resume restored jobs')
  await assert.rejects(engineAction('resume-restored-jobs'))
  await engineAction('stop')
  await engineAction('resume-restored-jobs')
  await startEngine(resources, work)
  assert.equal(await exists(state + '/jobs-paused'), false)
  assert.equal(await exists(state + '/worker.log'), true)
  await readCompany()

  if (process.env.OPENGTM_SMOKE_SKIP_UPDATE !== '1') {
    step('a different package updates the running idle engine and keeps the workspace')
    let next = newer, updated
    if (next) updated = JSON.parse(await readFile(join(next, 'manifest.json'), 'utf8'))
    else {
      // The same root filesystem with one more empty gzip member is a different package.
      next = await mkdtemp(join(work, 'next-'))
      const archive = join(next, 'runtime.tar.gz'), hash = createHash('sha256')
      await pipeline(createReadStream(join(resources, 'runtime.tar.gz')), createWriteStream(archive))
      await writeFile(archive, gzipSync(Buffer.alloc(0)), { flag: 'a' })
      for await (const chunk of createReadStream(archive)) hash.update(chunk)
      const [major, minor, patch] = manifest.componentVersion.split('.').map(Number)
      updated = { ...manifest, componentVersion: [major, minor, patch + 1].join('.'), bytes: (await stat(archive)).size, sha256: hash.digest('hex') }
      await writeFile(join(next, 'manifest.json'), JSON.stringify(updated))
      await copyFile(join(resources, 'update-components.py'), join(next, 'update-components.py'))
    }
    assert.notEqual(updated.sha256, manifest.sha256)
    measured.updatedPackage = updated.sha256.slice(0, 16) + ' components ' + updated.componentVersion
    const engineBefore = await inside('/usr/bin/sha256sum', '/opt/opengtm/engine.py')
    measured.updateSeconds = await seconds(async () => assert.equal(await startEngine(next, work), endpoint))
    assert.equal(await inside('/bin/cat', '/opt/opengtm/.package-sha256'), updated.sha256)
    assert.equal(await inside('/bin/cat', '/opt/opengtm/.components-version'), updated.componentVersion)
    assert.match(await inside('/bin/ls', '/opt'), /opengtm-before-/)
    measured.engineControlReplaced = await inside('/usr/bin/sha256sum', '/opt/opengtm/engine.py') !== engineBefore
    assert.equal(await engineAction('status'), 'ready')
    await readCompany()
    if (updated.componentVersion !== manifest.componentVersion) {
      // The older package may not take the migrated workspace back.
      await assert.rejects(startEngine(resources, work), /needs a newer desktop app/)
      await readCompany()
    }
  }
  await engineAction('stop')
  assert.equal(await engineAction('status'), 'stopped')
  console.log(JSON.stringify(measured, null, 2))
} finally { await cleanup() }
