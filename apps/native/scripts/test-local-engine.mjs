import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContainerBackend } from '../desktop/engine/container.mjs'
import { chooseBackend } from '../desktop/engine/select.mjs'
import { createWslBackend } from '../desktop/engine/wsl.mjs'
import { backup, restore } from '../desktop/backup.mjs'
import { spawn as spawnProcess } from 'node:child_process'

const engine = 'dev.opengtm.engine', pkg = 'dev.opengtm.package', components = 'dev.opengtm.components'
const owner = { [engine]: 'opengtm-desktop-v1' }

// A stand-in container runtime that keeps images, volumes and one engine process in memory.
function runtime({ installed = ['docker'], failure = {}, boots = true, absent = name => 'Error: No such object: ' + name } = {}) {
  const world = { images: {}, containers: {}, volumes: {}, calls: [], jobs: 'f', spawned: [] }
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
  const fail = stderr => ({ code: 1, stdout: '', stderr })
  const pairs = (argv, flag) => Object.fromEntries(argv.flatMap((value, i) => argv[i - 1] === flag ? [value.replace(/^LABEL /, '').split('=')] : []))
  async function run(cli, argv) {
    world.calls.push([cli, ...argv].join(' '))
    if (!installed.includes(cli)) return { missing: true, code: 127, stdout: '', stderr: '' }
    const [verb, ...rest] = argv
    if (verb === 'version' || verb === 'info') return failure[cli] ? fail(failure[cli]) : ok('29.0.0')
    if (verb === 'inspect') {
      const found = (rest[1] === 'image' ? world.images : world.containers)[rest[2]]
      return found ? ok(JSON.stringify([found])) : fail(absent(rest[2]))
    }
    if (verb === 'volume' && rest[0] === 'inspect') return world.volumes[rest[1]] ? ok(JSON.stringify([world.volumes[rest[1]]])) : fail('Error: No such volume')
    if (verb === 'volume') { world.volumes[rest.at(-1)] = { Labels: pairs(rest, '--label') }; return ok() }
    if (verb === 'import') { world.images[rest.at(-1)] = { Config: { Labels: pairs(rest, '--change') } }; return ok() }
    if (verb === 'tag') { world.images[rest[1]] = world.images[rest[0]]; return ok() }
    if (verb === 'images') return ok(Object.keys(world.images).join('\n'))
    if (verb === 'rmi') { delete world.images[rest[0]]; return ok() }
    if (verb === 'rm') { delete world.containers[rest[0]]; return ok() }
    if (verb === 'logs') return ok('postgres exited (1)')
    if (verb === 'stop') { world.containers[rest.at(-1)].State = { Running: false, ExitCode: 0 }; return ok() }
    if (verb === 'run' && rest.includes('--detach')) {
      const name = rest[rest.indexOf('--name') + 1]
      world.containers[name] = { Config: { Labels: pairs(rest, '--label'), Image: rest.at(-3) }, State: { Running: boots, ExitCode: boots ? 0 : 3 } }
      return ok('id')
    }
    if (verb === 'run') return ok('maintenance ' + rest.at(-1))
    if (verb === 'exec') {
      const command = rest.filter(arg => arg !== '-i').slice(1)
      if (command.includes('status')) return ok('ready')
      if (command.includes('stop')) { world.containers[rest[0]].State = { Running: false, ExitCode: 0 }; return ok() }
      if (command[0] === 'runuser') return ok(world.jobs)
      if (command.includes('setup-token')) return ok('token')
      return ok('{"status":201}')
    }
    return fail('unexpected ' + argv.join(' '))
  }
  const spawn = (cli, argv) => { world.spawned.push([cli, ...argv].join(' ')); return new EventEmitter() }
  return { world, run, spawn }
}

async function bundle(overrides = {}) {
  const resources = await mkdtemp(join(tmpdir(), 'opengtm-engine-'))
  const archive = Buffer.from('root filesystem ' + (overrides.componentVersion || ''))
  const manifest = { format: 1, componentVersion: '0.1.6', arch: 'x64', bytes: archive.length,
    sha256: createHash('sha256').update(archive).digest('hex'), ...overrides }
  await writeFile(join(resources, 'runtime.tar.gz'), archive)
  await writeFile(join(resources, 'manifest.json'), JSON.stringify(manifest))
  return { resources, manifest, done: () => rm(resources, { recursive: true, force: true }) }
}

const linux = fake => createContainerBackend({ platform: 'linux', arch: 'x64', env: { PATH: '/usr/bin' }, home: '/home/u',
  run: fake.run, spawn: fake.spawn, pause: async () => {}, startupTimeout: 2000 })
const called = (world, text) => world.calls.filter(call => call.includes(text))

test('each operating system selects its own backend', () => {
  assert.deepEqual(chooseBackend({ platform: 'win32', arch: 'x64', env: {} }), { id: 'wsl' })
  assert.match(chooseBackend({ platform: 'win32', arch: 'arm64', env: {} }).reason, /x64 Windows and WSL 2/)
  assert.deepEqual(chooseBackend({ platform: 'linux', arch: 'x64', env: {} }), { id: 'container' })
  assert.deepEqual(chooseBackend({ platform: 'linux', arch: 'arm64', env: {} }), { id: 'container' })
  assert.equal(chooseBackend({ platform: 'darwin', arch: 'arm64', env: {} }).id, undefined)
  assert.equal(chooseBackend({ platform: 'darwin', arch: 'x64', env: { OPENGTM_EXPERIMENTAL_LOCAL_ENGINE: '1' } }).id, undefined)
  assert.deepEqual(chooseBackend({ platform: 'darwin', arch: 'arm64', env: { OPENGTM_EXPERIMENTAL_LOCAL_ENGINE: '1' } }), { id: 'container' })
  assert.deepEqual(chooseBackend({ platform: 'win32', arch: 'x64', env: { OPENGTM_ENGINE_BACKEND: 'container' } }), { id: 'container' })
})

test('a missing or stopped container runtime is named with its remedy', async () => {
  const none = runtime({ installed: [] })
  assert.match(await linux(none).prerequisite(), /Install Docker Engine \(https:\/\/docs\.docker\.com\/engine\/install\/\) or Podman .*Connecting to a server needs no extra software/)
  const mac = createContainerBackend({ platform: 'darwin', arch: 'arm64', env: {}, home: '/Users/u', run: none.run })
  assert.match(await mac.prerequisite(), /Install Docker Desktop for Mac/)
  assert.match(await linux(runtime({ failure: { docker: 'permission denied while trying to connect to the Docker daemon socket' } })).prerequisite(), /usermod -aG docker/)
  assert.match(await linux(runtime({ failure: { docker: 'Cannot connect to the Docker daemon' } })).prerequisite(), /installed but not running.*systemctl start docker/)
  const fallback = runtime({ installed: ['docker', 'podman'], failure: { docker: 'Cannot connect to the Docker daemon' } })
  const backend = linux(fallback)
  assert.equal(await backend.prerequisite(), null)
  assert.equal(await backend.cli(), 'podman')
  const { resources, done } = await bundle()
  try { await assert.rejects(linux(none).start(resources, resources), /needs a container runtime/) } finally { await done() }
})

test('first use verifies the archive, imports it and starts one loopback container', async () => {
  const fake = runtime(), backend = linux(fake)
  const { resources, manifest, done } = await bundle()
  try {
    await writeFile(join(resources, 'runtime.tar.gz'), 'tampered archive!!')
    await assert.rejects(backend.start(resources, resources), /failed integrity verification/)
    assert.equal(called(fake.world, 'import').length, 0)
    await writeFile(join(resources, 'runtime.tar.gz'), 'root filesystem ')
    assert.equal(await backend.start(resources, resources), 'http://127.0.0.1:43123')
    const image = 'opengtm-desktop-runtime:' + manifest.sha256.slice(0, 16)
    assert.equal(fake.world.images[image].Config.Labels[pkg], manifest.sha256)
    assert.deepEqual(fake.world.volumes['opengtm-desktop-data'].Labels, owner)
    const [launch] = called(fake.world, 'run --detach')
    assert.match(launch, /--publish 127\.0\.0\.1:43123:43123 --volume opengtm-desktop-data:\/var\/lib\/opengtm-desktop --env OPENGTM_ENGINE_BIND=0\.0\.0\.0/)
    assert.match(launch, /--restart no .*seccomp=.*seccomp-chromium\.json/)
    assert.ok(!launch.includes('--rm') && launch.endsWith(image + ' /opt/opengtm/engine.py serve'))
    // A running engine is reused, and the verified image is not imported again.
    assert.equal(await backend.start(resources, resources), 'http://127.0.0.1:43123')
    assert.equal(called(fake.world, 'run --detach').length, 1)
    assert.equal(called(fake.world, 'import').length, 1)
    assert.equal(await backend.action('setup-token'), 'token')
    assert.equal(await backend.program('script', '{}'), '{"status":201}')
    assert.equal(await backend.action('stop'), '')
    assert.equal(await backend.action('status'), 'stopped')
    // The stopped container is replaced. The volume carries the workspace.
    await backend.start(resources, resources)
    assert.equal(called(fake.world, 'run --detach').length, 2)
    assert.equal(called(fake.world, 'volume create').length, 1)
  } finally { await done() }
})

test('Podman wording for a missing image or container counts as absent', async () => {
  const fake = runtime({ installed: ['podman'], absent: name => `Error: ${name}: image not known` }), { resources, done } = await bundle()
  try {
    assert.equal(await linux(fake).start(resources, resources), 'http://127.0.0.1:43123')
    assert.equal(called(fake.world, 'podman import').length, 1)
  } finally { await done() }
})

test('a package for another architecture or a foreign container is refused', async () => {
  const other = await bundle({ arch: 'arm64' })
  try { await assert.rejects(linux(runtime()).provision(other.resources, other.resources), /Unsupported local engine package/) } finally { await other.done() }
  const fake = runtime(), { resources, done } = await bundle()
  fake.world.containers['opengtm-desktop-engine'] = { Config: { Labels: {} }, State: { Running: true } }
  try {
    await assert.rejects(linux(fake).start(resources, resources), /already in use by another installation/)
    await assert.rejects(linux(fake).action('setup-token'), /already in use by another installation/)
    assert.equal(called(fake.world, 'import').length, 0)
  } finally { await done() }
})

test('a failed start reports the exit and saves the container log', async () => {
  const fake = runtime({ boots: false }), { resources, done } = await bundle()
  try {
    await assert.rejects(linux(fake).start(resources, resources), /Engine exited with code 3\. See .*engine-startup\.log/)
    assert.match(await readFile(join(resources, 'engine-startup.log'), 'utf8'), /postgres exited/)
  } finally { await done() }
})

test('an updated package replaces an idle engine and keeps the workspace volume', async () => {
  const fake = runtime(), backend = linux(fake)
  const first = await bundle(), next = await bundle({ componentVersion: '0.1.7' })
  try {
    await backend.start(first.resources, first.resources)
    const before = fake.world.volumes['opengtm-desktop-data']
    fake.world.jobs = 't'
    await assert.rejects(backend.start(next.resources, next.resources), /Local work is running/)
    assert.equal(fake.world.containers['opengtm-desktop-engine'].Config.Labels[pkg], first.manifest.sha256)
    assert.equal(fake.world.containers['opengtm-desktop-engine'].State.Running, true)
    fake.world.jobs = 'f'
    await backend.start(next.resources, next.resources)
    const updated = fake.world.containers['opengtm-desktop-engine'].Config.Labels
    assert.equal(updated[pkg], next.manifest.sha256)
    assert.equal(updated[components], '0.1.7')
    assert.equal(fake.world.volumes['opengtm-desktop-data'], before)
    // The previous image stays available for a manual rollback.
    assert.ok(fake.world.images['opengtm-desktop-runtime:' + first.manifest.sha256.slice(0, 16)])
    assert.equal(fake.world.images['opengtm-desktop-runtime:current'].Config.Labels[pkg], next.manifest.sha256)
    // An older package may not take over a workspace migrated by a newer one.
    await assert.rejects(backend.start(first.resources, first.resources), /needs a newer desktop app/)
    assert.equal(fake.world.containers['opengtm-desktop-engine'].Config.Labels[pkg], next.manifest.sha256)
  } finally { await first.done(); await next.done() }
})

test('maintenance and agent access run against the workspace volume and the engine container', async () => {
  const fake = runtime(), backend = linux(fake), { resources, done } = await bundle()
  try {
    await assert.rejects(backend.maintenance('backup'), /Start This computer once/)
    await backend.provision(resources, resources)
    await backend.maintenance('backup')
    assert.equal(fake.world.spawned[0], 'docker run --rm --interactive --network none --volume opengtm-desktop-data:/var/lib/opengtm-desktop opengtm-desktop-runtime:current /usr/local/bin/python /opt/opengtm/maintenance.py backup')
    assert.equal(await backend.action('resume-restored-jobs'), 'maintenance resume-restored-jobs')
    await assert.rejects(backend.mcp(), /Start This computer first/)
    await backend.start(resources, resources)
    await backend.mcp()
    assert.equal(fake.world.spawned[1], 'docker exec --interactive opengtm-desktop-engine /opt/opengtm/engine.py mcp')
  } finally { await done() }
})

test('Windows explains unavailable WSL before attempting any import', async () => {
  const { resources, done } = await bundle({ arch: process.arch })
  try {
    for (const [code, action] of [['ENOENT', /WSL 2.*restart Windows/], [1, /wsl --status/]]) {
      const calls = []
      const backend = createWslBackend({ run: async (_, argv) => {
        calls.push(argv)
        throw Object.assign(new Error('internal command output'), { code })
      } })
      const help = await backend.prerequisite()
      assert.match(help, action)
      assert.match(help, /connect to a server without WSL/)
      await assert.rejects(backend.start(resources, resources), { message: help })
      assert.deepEqual(calls, [['--list', '--quiet'], ['--list', '--quiet']])
    }
  } finally { await done() }
})

test('Windows import failures offer recovery without exposing paths or continuing setup', async () => {
  const { resources, done } = await bundle({ arch: process.arch })
  try {
    const calls = []
    const backend = createWslBackend({ run: async (_, argv) => {
      calls.push(argv[0])
      if (argv[0] === '--list') return { stdout: Buffer.from('Ubuntu\r\n', 'utf16le') }
      throw Object.assign(new Error('internal command output'), { killed: true })
    } })
    assert.equal(await backend.prerequisite(), null)
    await assert.rejects(backend.start(resources, resources), /^Error: The WSL import timed out\. Check free disk space.*This computer again\.$/)
    assert.deepEqual(calls, ['--list', '--list', '--import'])
  } finally { await done() }
})

test('the Windows backend uses OpenGTM-Desktop unless a test names a disposable distribution', async () => {
  // A stand-in wsl.exe with no distribution registered yet.
  const calls = [], spawned = []
  const run = async (_file, argv) => {
    calls.push(argv)
    return { stdout: Buffer.from(argv.includes('/etc/opengtm-engine') ? 'opengtm-desktop-v1' : argv.at(-1) === 'status' ? 'stopped' : '') }
  }
  const spawn = (_file, argv) => { spawned.push(argv); return new EventEmitter() }
  assert.equal(createWslBackend({ env: {}, run, spawn }).distribution, 'OpenGTM-Desktop')
  for (const name of ['Ubuntu', 'OpenGTM-', 'OpenGTM-Smoke 1', 'OpenGTM-Smoke;--unregister', 'opengtm-smoke'])
    assert.throws(() => createWslBackend({ env: { OPENGTM_ENGINE_WSL_DISTRIBUTION: name } }), /Invalid local engine distribution name/)
  const backend = createWslBackend({ env: { OPENGTM_ENGINE_WSL_DISTRIBUTION: 'OpenGTM-Smoke-1' }, run, spawn })
  const { resources, done } = await bundle({ arch: process.arch })
  try {
    await backend.provision(resources, resources)
    assert.deepEqual(calls.find(argv => argv[0] === '--import'),
      ['--import', 'OpenGTM-Smoke-1', join(resources, 'runtime', 'OpenGTM-Smoke-1'), join(resources, 'runtime.tar.gz'), '--version', '2'])
    assert.equal(await backend.action('status'), 'stopped')
    await backend.maintenance('backup')
    await backend.mcp()
    const targets = [...calls, ...spawned].filter(argv => argv[0] !== '--list' && argv[0] !== '--import')
      .map(argv => argv[argv.findIndex(arg => arg === '--distribution' || arg === '-d') + 1])
    assert.ok(targets.length >= 5 && targets.every(name => name === 'OpenGTM-Smoke-1'), JSON.stringify(targets))
    assert.ok(![...calls, ...spawned].flat().includes('OpenGTM-Desktop'))
  } finally { await done() }
})

test('a restore the engine refuses reports the maintenance failure', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'opengtm-backup-')), file = join(directory, 'workspace.ogtm')
  const node = script => async () => spawnProcess(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'inherit'] })
  try {
    // Larger than the pipe buffers, so the engine exits while the backup is still being sent to it.
    await backup(file, 'correct horse battery', node('process.stdout.write(Buffer.alloc(8 << 20, 7))'))
    await assert.rejects(restore(file, 'another passphrase', node('process.exit(0)')))
    await assert.rejects(restore(file, 'correct horse battery', node('process.exit(1)')), /Engine maintenance failed \(1\)/)
    const received = join(directory, 'received')
    await restore(file, 'correct horse battery', node(`process.stdin.pipe(require('node:fs').createWriteStream(${JSON.stringify(received)}))`))
    assert.deepEqual(await readFile(received), Buffer.alloc(8 << 20, 7))
  } finally { await rm(directory, { recursive: true, force: true }) }
})
