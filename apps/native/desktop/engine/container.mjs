import { spawn as spawnChild } from 'node:child_process'
import { appendFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readManifest, updatable, verifyArchive } from './package.mjs'

// Linux and macOS backend: the same archive the Windows backend imports into WSL is
// imported as an image for a container runtime the user installed (Docker or Podman).
// One named container runs the engine, one named volume holds the workspace, and the
// API is published on the host's loopback interface only.
const marker = 'opengtm-desktop-v1'
const label = { engine: 'dev.opengtm.engine', package: 'dev.opengtm.package', components: 'dev.opengtm.components' }
const state = '/var/lib/opengtm-desktop'
const control = '/opt/opengtm/engine.py'
const python = '/usr/local/bin/python'
const activeJobs = ['runuser', '-u', 'postgres', '--', '/usr/lib/postgresql/16/bin/psql', '-XqAt', '-h', state + '/socket',
  '-p', '43124', '-d', 'postgres', '-c', "SELECT EXISTS (SELECT 1 FROM jobs WHERE status='processing')"]

export class PrerequisiteError extends Error {}

const install = {
  linux: 'Install Docker Engine (https://docs.docker.com/engine/install/) or Podman (https://podman.io/docs/installation)',
  darwin: 'Install Docker Desktop for Mac (https://docs.docker.com/desktop/setup/install/mac-install/) and start it',
  win32: 'Install Docker Desktop (https://docs.docker.com/desktop/setup/install/windows-install/) and start it'
}
const after = ', then choose This computer again. Connecting to a server needs no extra software.'

// Desktop launchers often start applications with a shorter PATH than a terminal has.
export function searchPath(platform, env, home) {
  const extra = platform === 'darwin'
    ? ['/usr/local/bin', '/opt/homebrew/bin', join(home, '.docker/bin'), '/Applications/Docker.app/Contents/Resources/bin', '/opt/podman/bin']
    : platform === 'linux' ? ['/usr/local/bin', '/usr/bin', '/bin', '/snap/bin', join(home, '.local/bin')] : []
  return [...new Set([...(env.PATH || env.Path || '').split(delimiter).filter(Boolean), ...extra])].join(delimiter)
}

// Resolves with the exit status and output. Only a missing executable is reported as `missing`.
function execute(file, argv, { timeout = 30000, input, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnChild(file, argv, { env, windowsHide: true, timeout, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    const out = [], err = []
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('error', error => error.code === 'ENOENT' ? resolve({ missing: true, code: 127, stdout: '', stderr: '' }) : reject(error))
    child.on('close', (code, signal) => resolve({ code: code ?? 1, stdout: Buffer.concat(out).toString().trim(),
      stderr: signal ? 'The container runtime did not answer in time.' : Buffer.concat(err).toString().trim() }))
    if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input) }
  })
}

const newer = (a, b) => {
  const [x, y] = [a, b].map(v => String(v).split('.').map(Number))
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  return false
}

export function createContainerBackend({ platform = process.platform, arch = process.arch, env = process.env, home = homedir(),
  run = execute, spawn = spawnChild, pause = delay, startupTimeout = 120000 } = {}) {
  const instance = env.OPENGTM_ENGINE_INSTANCE || 'opengtm-desktop'
  const port = Number(env.OPENGTM_ENGINE_PORT || 43123)
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(instance) || !Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid local engine instance settings.')
  const container = instance + '-engine', volume = instance + '-data', repository = instance + '-runtime'
  const current = repository + ':current'
  const endpoint = 'http://127.0.0.1:' + port
  const childEnv = { ...env, PATH: searchPath(platform, env, home) }
  let cli

  // Finds a container runtime that answers. The message names what to install or start.
  async function detect() {
    if (cli) return cli
    const problems = []
    for (const name of env.OPENGTM_CONTAINER_CLI ? [env.OPENGTM_CONTAINER_CLI] : ['docker', 'podman']) {
      const podman = /podman/i.test(name)
      const probe = await run(name, podman ? ['info', '--format', '{{.Version.Version}}'] : ['version', '--format', '{{.Server.Version}}'], { env: childEnv, timeout: 20000 })
      if (probe.missing) continue
      if (probe.code === 0 && probe.stdout) return cli = name
      const title = podman ? 'Podman' : 'Docker'
      if (/permission denied/i.test(probe.stderr)) problems.push(title + ' is installed but your account may not use it. ' + (podman ? 'Check the Podman installation'
        : 'Add your account to the docker group (sudo usermod -aG docker $USER), sign out and back in') + after)
      else problems.push(title + ' is installed but not running. ' + (podman ? (platform === 'linux' ? 'Check that "podman info" succeeds' : 'Run "podman machine start"')
        : (platform === 'linux' ? 'Start it (sudo systemctl start docker, or open Docker Desktop)' : 'Open Docker Desktop and wait until it reports that it is running')) + after)
    }
    throw new PrerequisiteError(problems[0] || 'This computer needs a container runtime for the local engine. ' + (install[platform] || install.linux) + after)
  }

  async function docker(argv, options = {}) {
    const result = await run(await detect(), argv, { env: childEnv, ...options })
    if (result.missing) { cli = undefined; throw new PrerequisiteError('The container runtime is no longer installed. ' + (install[platform] || install.linux) + after) }
    if (result.code !== 0) throw new Error(result.stderr.slice(-1500) || 'The container runtime reported an error (' + result.code + ').')
    return result.stdout
  }

  async function inspect(kind, name) {
    const result = await run(await detect(), kind === 'volume' ? ['volume', 'inspect', name] : ['inspect', '--type', kind, name], { env: childEnv })
    if (result.code !== 0) {
      if (!result.missing && /no such|not found|not known|unable to find|failed to find/i.test(result.stderr)) return null
      throw new Error(result.stderr.slice(-1500) || 'The container runtime reported an error.')
    }
    return JSON.parse(result.stdout)[0]
  }

  const labels = found => (kind => kind?.Labels || {})(found?.Config || found)
  const foreign = what => new Error('The ' + what + ' name is already in use by another installation.')

  async function owned() {
    const found = await inspect('container', container)
    if (!found) throw new Error('Start This computer first.')
    if (labels(found)[label.engine] !== marker) throw foreign('container')
    return found
  }

  const running = found => found?.State?.Running === true
  const inside = (argv, options) => docker(['exec', ...(options?.input === undefined ? [] : ['-i']), container, ...argv], options)

  async function status() {
    const found = await inspect('container', container)
    if (!running(found)) return 'stopped'
    try { return await inside([control, 'status']) === 'ready' ? 'ready' : 'stopped' } catch { return 'stopped' }
  }

  async function halt() {
    if (running(await inspect('container', container))) {
      try { await inside([control, 'stop'], { timeout: 180000 }) } catch { /* The stop below also asks the engine to drain. */ }
      await docker(['stop', '-t', '120', container], { timeout: 180000 })
    }
  }

  async function provision(resources, data) {
    await mkdir(data, { recursive: true })
    const manifest = await readManifest(resources, arch)
    await detect()
    const image = repository + ':' + manifest.sha256.slice(0, 16)
    const [existing, storage] = [await inspect('container', container), await inspect('volume', volume)]
    if (existing && labels(existing)[label.engine] !== marker) throw foreign('container')
    if (storage && labels(storage)[label.engine] !== marker) throw foreign('volume')
    const replace = existing && labels(existing)[label.package] !== manifest.sha256
    if (replace) {
      if (!updatable(manifest)) throw new Error('This package cannot update the existing runtime.')
      if (newer(labels(existing)[label.components] || '0.0.0', manifest.componentVersion)) throw new Error('Local engine update failed. This runtime needs a newer desktop app')
    }
    if (labels(await inspect('image', image))[label.package] !== manifest.sha256) {
      const archive = join(resources, 'runtime.tar.gz')
      // Verify before the runtime reads the archive and before a working engine is stopped.
      await verifyArchive(archive, manifest)
      await docker(['import', '--change', `LABEL ${label.engine}=${marker}`, '--change', `LABEL ${label.package}=${manifest.sha256}`,
        '--change', `LABEL ${label.components}=${manifest.componentVersion || '0.1.4'}`, archive, image], { timeout: 1800000 })
    }
    if (!storage) await docker(['volume', 'create', '--label', `${label.engine}=${marker}`, volume])
    if (replace) {
      // The workspace lives in the volume. Replacing the container swaps every component at once.
      if (running(existing) && await status() === 'ready' && await inside(activeJobs) !== 'f') {
        throw new Error('Local engine update failed. Local work is running. Reopen This computer after it finishes.')
      }
      await halt()
      await docker(['rm', container])
      // Keep the previous image so a failed update can be rolled back by hand.
      const keep = new Set([image, current, existing.Config?.Image])
      for (const tag of (await docker(['images', '--filter', `label=${label.engine}=${marker}`, '--format', '{{.Repository}}:{{.Tag}}'])).split(/\r?\n/)) {
        if (tag.replace(/^localhost\//, '').startsWith(repository + ':') && !keep.has(tag) && !keep.has(tag.replace(/^localhost\//, ''))) {
          try { await docker(['rmi', tag]) } catch { /* Still referenced. */ }
        }
      }
    }
    await docker(['tag', image, current])
    return { manifest, image }
  }

  async function saveLog(data) {
    const file = join(data, 'engine-startup.log')
    const result = await run(await detect(), ['logs', '--tail', '400', container], { env: childEnv })
    await appendFile(file, `\n--- ${new Date().toISOString()} ${container} ---\n${result.stdout}\n${result.stderr}\n`, { mode: 0o600 })
    return file
  }

  async function start(resources, data) {
    const { manifest, image } = await provision(resources, data)
    let found = await inspect('container', container)
    if (running(found)) {
      if (await status() === 'ready') return endpoint
    } else {
      if (found) await docker(['rm', container])
      try {
        await docker(['run', '--detach', '--name', container, '--init', '--restart', 'no', '--stop-timeout', '180',
          '--label', `${label.engine}=${marker}`, '--label', `${label.package}=${manifest.sha256}`,
          '--label', `${label.components}=${manifest.componentVersion || '0.1.4'}`,
          '--publish', `127.0.0.1:${port}:43123`, '--volume', `${volume}:${state}`, '--env', 'OPENGTM_ENGINE_BIND=0.0.0.0',
          // Chromium's sandbox creates user namespaces. The default profiles forbid that.
          '--shm-size', '1g', '--security-opt', 'seccomp=' + join(resources, 'seccomp-chromium.json'), '--security-opt', 'apparmor=unconfined',
          image, control, 'serve'], { timeout: 120000 })
      } catch (error) {
        if (/address already in use|port is already allocated|ports are not available/i.test(error.message)) {
          throw new Error(`Port ${port} on this computer is in use by another program. Stop that program, then choose This computer again.`)
        }
        throw error
      }
    }
    const deadline = Date.now() + startupTimeout
    let problem = 'Engine startup timed out'
    while (Date.now() < deadline) {
      found = await inspect('container', container)
      if (!running(found)) { problem = 'Engine exited with code ' + (found?.State?.ExitCode ?? 'unknown'); break }
      if (await status() === 'ready') return endpoint
      await pause(600)
    }
    throw new Error(problem + '. See ' + await saveLog(data))
  }

  async function oneOff(name) {
    if (!await inspect('image', current)) throw new Error('Start This computer once before using this command.')
    return ['run', '--rm', '--interactive', '--network', 'none', '--volume', `${volume}:${state}`, current, python, '/opt/opengtm/maintenance.py', name]
  }

  async function action(name) {
    if (name === 'status') return status()
    if (name === 'stop') { await halt(); return '' }
    if (name === 'resume-restored-jobs') return docker(await oneOff(name), { input: '' })
    await owned()
    return inside([control, name])
  }

  const pipes = { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true, env: childEnv }
  return {
    id: 'container', title: 'desktop engine container', endpoint, container, volume, repository,
    prerequisite: () => detect().then(() => null, error => { if (error instanceof PrerequisiteError) return error.message; throw error }),
    provision: async (resources, data) => { await provision(resources, data) },
    start, action, owned: async () => { await owned() },
    program: (script, input) => inside([python, '-c', script], { input, timeout: 35000 }),
    maintenance: async (name, options) => spawn(await detect(), await oneOff(name), { ...pipes, ...options }),
    mcp: async () => { await owned(); return spawn(await detect(), ['exec', '--interactive', container, control, 'mcp'], pipes) },
    cli: detect
  }
}
