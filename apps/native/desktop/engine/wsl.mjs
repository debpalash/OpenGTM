import { execFile, spawn as spawnChild } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { readManifest, updatable, verifyArchive } from './package.mjs'

// Windows backend: the archive is imported as a private WSL 2 distribution.
const execute = promisify(execFile)
const control = '/opt/opengtm/engine.py'
const python = '/usr/local/bin/python'

export function createWslBackend({ env = process.env, run = execute, spawn = spawnChild } = {}) {
  // Tests import a disposable distribution beside the real one. The desktop app never sets this.
  const distro = env.OPENGTM_ENGINE_WSL_DISTRIBUTION || 'OpenGTM-Desktop'
  if (!/^OpenGTM-[A-Za-z0-9][A-Za-z0-9-]{0,47}$/.test(distro)) throw new Error('Invalid local engine distribution name.')
  const wsl = join(env.SystemRoot || 'C:/Windows', 'System32', 'wsl.exe')
  const args = ['--distribution', distro, '--user', 'root', '--exec']
  const endpoint = 'http://127.0.0.1:43123'

  async function call(argv, timeout = 30000) {
    const result = await run(wsl, argv, { windowsHide: true, timeout, encoding: 'buffer' })
    return result.stdout.toString(result.stdout.includes(0) ? 'utf16le' : 'utf8').trim()
  }

  async function verifyOwner() {
    const marker = await call([...args, '/bin/cat', '/etc/opengtm-engine'])
    if (marker !== 'opengtm-desktop-v1') throw new Error('The WSL distribution name is already in use by another installation.')
  }

  async function installed() {
    let list
    try { list = await call(['--list', '--quiet']) }
    catch (error) {
      const action = error.code === 'ENOENT'
        ? 'This computer needs Windows Subsystem for Linux (WSL 2). Enable it and restart Windows.'
        : 'OpenGTM could not list WSL distributions. Check "wsl --status" in PowerShell and make sure WSL 2 is enabled.'
      throw new Error(action + ' You can connect to a server without WSL.')
    }
    return list.split(/\r?\n/).map(s => s.trim()).includes(distro)
  }

  async function provision(resources, data) {
    await mkdir(data, { recursive: true })
    const archive = join(resources, 'runtime.tar.gz')
    const manifest = await readManifest(resources)
    if (await installed()) {
      await verifyOwner()
      const current = await call([...args, python, '-c', "from pathlib import Path;p=Path('/opt/opengtm/.package-sha256');print(p.read_text() if p.exists() else '')"])
      if (current === manifest.sha256) return
      if (!updatable(manifest)) throw new Error('This package cannot update the existing runtime.')
      const helper = await readFile(join(resources, 'update-components.py'), 'utf8')
      const child = spawn(wsl, [...args, python, '-c', helper, manifest.sha256, String(manifest.bytes), manifest.componentVersion], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
      let errorText = ''
      child.stderr.on('data', bytes => { errorText = (errorText + bytes.toString()).slice(-1500) })
      const done = new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('close', code => code === 0 ? resolve() : reject(new Error(errorText.trim() || 'Local engine update failed.')))
      })
      const [update, transfer] = await Promise.allSettled([done, pipeline(createReadStream(archive), child.stdin)])
      if (update.status === 'rejected') throw update.reason
      if (transfer.status === 'rejected') throw transfer.reason
      return
    }
    await verifyArchive(archive, manifest)
    const path = join(data, 'runtime', distro)
    await mkdir(path, { recursive: true })
    try { await call(['--import', distro, path, archive, '--version', '2'], 600000) }
    catch (error) {
      const reason = error.killed ? 'The WSL import timed out.' : 'WSL could not import the local engine.'
      throw new Error(reason + ' Check free disk space and run "wsl --status" in PowerShell. Then choose This computer again.')
    }
    await verifyOwner()
    await call([...args, python, '-c', "import sys;from pathlib import Path;p=Path('/opt/opengtm');(p/'.package-sha256').write_text(sys.argv[1]);(p/'.components-version').write_text(sys.argv[2])", manifest.sha256, manifest.componentVersion || '0.1.4'])
  }

  async function start(resources, data) {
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

  // Runs a Python program inside the engine with JSON on standard input and output.
  function program(script, input) {
    return new Promise((resolve, reject) => {
      const child = execFile(wsl, [...args, python, '-c', script],
        { windowsHide: true, timeout: 35000, maxBuffer: 65536 }, (error, output) => error ? reject(error) : resolve(output))
      child.stdin.on('error', reject)
      child.stdin.end(input)
    })
  }

  async function action(name) {
    await verifyOwner()
    if (name === 'resume-restored-jobs') return call([...args, python, '/opt/opengtm/maintenance.py', name])
    return call([...args, control, name], name === 'stop' ? 180000 : 30000)
  }

  const pipes = { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true }
  return {
    id: 'wsl', title: 'Windows desktop engine', distribution: distro, endpoint, provision, start, program, action, owned: verifyOwner,
    prerequisite: () => installed().then(() => null, error => error.message),
    maintenance: async (name, options) => spawn(wsl, ['-d', distro, '-u', 'root', '--exec', python, '/opt/opengtm/maintenance.py', name], { ...pipes, ...options }),
    mcp: async () => spawn(wsl, ['-d', distro, '-u', 'root', '--exec', control, 'mcp'], pipes)
  }
}
