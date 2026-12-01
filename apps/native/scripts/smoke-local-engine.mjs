// Drives a disposable local engine through the container backend with a real Docker or Podman:
// import, first start, setup, agent access, the browser sandbox, stop, warm start, encrypted
// backup, restore onto empty storage and a package update. It prints the measurements as JSON.
//
//   node scripts/smoke-local-engine.mjs [ENGINE_PACKAGE_DIRECTORY]
//
// It uses its own container, volume, image and port and removes them afterwards.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'

process.env.OPENGTM_ENGINE_INSTANCE ||= 'opengtm-smoke-' + process.pid
process.env.OPENGTM_ENGINE_PORT ||= '43923'
if (process.platform === 'win32' || process.platform === 'darwin') process.env.OPENGTM_ENGINE_BACKEND ||= 'container'
if (process.env.OPENGTM_ENGINE_INSTANCE === 'opengtm-desktop') throw new Error('Refusing to run against the real desktop engine.')

const { engineAction, mcpProcess, provision, setupLocalAdmin, startEngine } = await import('../desktop/engine.mjs')
const { backup, restore } = await import('../desktop/backup.mjs')
const { createContainerBackend } = await import('../desktop/engine/container.mjs')

const resources = resolve(process.argv[2] || fileURLToPath(new URL('../engine/dist/', import.meta.url)))
const names = createContainerBackend()
const cli = await names.cli()
const work = await mkdtemp(join(tmpdir(), 'opengtm-engine-smoke-'))
const run = promisify(execFile)
const docker = async (...argv) => (await run(cli, argv, { maxBuffer: 1 << 24 })).stdout.trim()
const seconds = async task => { const from = performance.now(); await task(); return Math.round((performance.now() - from) / 100) / 10 }
const measured = { runtime: cli + ' ' + await docker('version', '--format', '{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}').catch(() => docker('--version')),
  host: process.platform + '/' + process.arch }
const step = text => console.error('• ' + text)

async function api(path, { body, token, workspace, method } = {}) {
  const response = await fetch(names.endpoint + path, { method: method || (body ? 'POST' : 'GET'), body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(workspace ? { 'X-Workspace-Id': workspace } : {}) },
    signal: AbortSignal.timeout(60000) })
  assert.ok(response.ok, path + ' returned HTTP ' + response.status)
  return response.json()
}

async function cleanup() {
  await docker('rm', '--force', '--volumes', names.container).catch(() => {})
  await docker('volume', 'rm', '--force', names.volume).catch(() => {})
  const images = (await docker('images', '--format', '{{.Repository}}:{{.Tag}}').catch(() => '')).split(/\r?\n/)
  for (const image of images) if (image.replace(/^localhost\//, '').startsWith(names.repository + ':')) await docker('rmi', '--force', image).catch(() => {})
  await rm(work, { recursive: true, force: true })
}

try {
  const manifest = JSON.parse(await readFile(join(resources, 'manifest.json'), 'utf8'))
  measured.archiveBytes = manifest.bytes

  step('import the verified archive')
  measured.importSeconds = await seconds(() => provision(resources, work))
  measured.imageBytes = Number(await docker('image', 'inspect', names.repository + ':current', '--format', '{{.Size}}'))

  step('first start')
  measured.firstStartSeconds = await seconds(async () => assert.equal(await startEngine(resources, work), names.endpoint))
  assert.equal((await api('/healthz')).status, 'ok')
  assert.equal(await engineAction('status'), 'ready')
  assert.match(await engineAction('setup-token'), /^[a-f0-9]{64}$/)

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

  step('Chromium starts with its sandbox as the browser service user')
  const page = await docker('exec', names.container, '/bin/sh', '-c',
    'exec setpriv --reuid=10002 --regid=10002 --clear-groups --inh-caps=-all --bounding-set=-all --no-new-privs env -i HOME=/tmp ' +
    '"$(find /ms-playwright -type f \\( -name chrome-headless-shell -o -name headless_shell \\) | head -n 1)" --dump-dom "data:text/html,<p>sandbox-ok</p>" 2>&1').catch(error => error.stdout || error.message)
  measured.chromiumSandbox = /sandbox-ok/.test(page)
  // OPENGTM_SMOKE_SANDBOX=report records what the host allows instead of requiring the sandbox.
  if (process.env.OPENGTM_SMOKE_SANDBOX === 'report') { if (!measured.chromiumSandbox) measured.chromiumSandboxError = page.slice(-400) }
  else assert.ok(measured.chromiumSandbox, page)

  step('idle memory and disk use')
  await delay(Number(process.env.OPENGTM_SMOKE_IDLE_SECONDS || 30) * 1000)
  measured.idleMemory = await docker('stats', '--no-stream', '--format', '{{.MemUsage}}', names.container)
  measured.workspaceBytes = Number((await docker('exec', names.container, 'du', '-sb', '/var/lib/opengtm-desktop')).split(/\s/)[0])

  step('stop, then start again with the same workspace')
  measured.stopSeconds = await seconds(() => engineAction('stop'))
  assert.equal(await engineAction('status'), 'stopped')
  assert.equal(await docker('inspect', '--type', 'container', names.container, '--format', '{{.State.Running}} {{.State.ExitCode}}'), 'false 0')
  measured.warmStartSeconds = await seconds(() => startEngine(resources, work))
  await readCompany()

  step('encrypted backup, then restore onto empty storage')
  const file = join(work, 'workspace.ogtm'), passphrase = randomBytes(12).toString('hex')
  await engineAction('stop')
  await backup(file, passphrase)
  measured.backupBytes = (await stat(file)).size
  await docker('rm', names.container)
  await docker('volume', 'rm', names.volume)
  await provision(resources, work)
  await assert.rejects(restore(file, 'not the passphrase'))
  await restore(file, passphrase)
  await startEngine(resources, work)
  await readCompany()
  await engineAction('stop')
  await engineAction('resume-restored-jobs')
  await startEngine(resources, work)
  await readCompany()

  if (process.env.OPENGTM_SMOKE_SKIP_UPDATE !== '1') {
    step('a newer package replaces the running idle engine and keeps the workspace')
    // The same root filesystem with one more empty gzip member is a different package.
    const next = await mkdtemp(join(work, 'next-'))
    const archive = join(next, 'runtime.tar.gz'), hash = createHash('sha256')
    await pipeline(createReadStream(join(resources, 'runtime.tar.gz')), createWriteStream(archive))
    await writeFile(archive, gzipSync(Buffer.alloc(0)), { flag: 'a' })
    for await (const chunk of createReadStream(archive)) hash.update(chunk)
    const [major, minor, patch] = manifest.componentVersion.split('.').map(Number)
    const updated = { ...manifest, componentVersion: [major, minor, patch + 1].join('.'), bytes: (await stat(archive)).size, sha256: hash.digest('hex') }
    await writeFile(join(next, 'manifest.json'), JSON.stringify(updated))
    await copyFile(join(resources, 'seccomp-chromium.json'), join(next, 'seccomp-chromium.json'))
    measured.updateSeconds = await seconds(() => startEngine(next, work))
    assert.equal(await docker('inspect', '--type', 'container', names.container, '--format', '{{index .Config.Labels "dev.opengtm.package"}}'), updated.sha256)
    await readCompany()
    // The older package may not take the migrated workspace back.
    await assert.rejects(startEngine(resources, work), /needs a newer desktop app/)
    await readCompany()
  }
  await engineAction('stop')
  console.log(JSON.stringify(measured, null, 2))
} finally { await cleanup() }
