import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, writeFile, readFile, copyFile, rm } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { createGzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const out = fileURLToPath(new URL('../engine/dist/', import.meta.url))
const docker = process.env.DOCKER_CLI || 'docker'
function command(args, stdout = 'inherit') {
  const child = spawn(docker, args, { cwd: root, stdio: ['ignore', stdout, 'inherit'] })
  const done = new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`docker ${args[0]} exited ${code}`)))
  })
  return { child, done }
}
await mkdir(out, { recursive: true })
// The archive runs on the architecture of the Docker server that built it.
const probe = command(['version', '--format', '{{.Server.Arch}}'], 'pipe')
let serverArch = ''
probe.child.stdout.on('data', chunk => { serverArch += chunk })
await probe.done
const arch = { amd64: 'x64', arm64: 'arm64' }[serverArch.trim()]
if (!arch) throw new Error('Unsupported Docker server architecture: ' + serverArch.trim())
await command(['compose', '--profile', 'mcp', 'build', 'api-go', 'worker-go', 'scheduler-go', 'browser', 'mcp']).done
await command(['build', '-f', 'apps/native/engine/Dockerfile.ai', '-t', 'opengtm-desktop-ai:local', 'apps/native/engine']).done
await command(['build', '-t', 'opengtm-desktop-runtime:local', 'apps/native/engine']).done
const id = 'opengtm-export-' + randomUUID()
await command(['create', '--name', id, 'opengtm-desktop-runtime:local']).done
const tmp = out + '/runtime.tar.gz.part'
try {
  const stream = command(['export', id], 'pipe')
  const hash = createHash('sha256')
  let bytes = 0
  const digest = new Transform({ transform(chunk, _, cb) { hash.update(chunk); bytes += chunk.length; cb(null, chunk) } })
  await Promise.all([stream.done, pipeline(stream.child.stdout, createGzip({ level: 3 }), digest, createWriteStream(tmp))])
  await rename(tmp, out + '/runtime.tar.gz')
  const { engineComponentVersion: componentVersion } = JSON.parse(await readFile(new URL('../package.json', import.meta.url),'utf8'))
  await copyFile(new URL('../engine/update-components.py', import.meta.url), out + '/update-components.py')
  // The container backend applies the browser service's sandbox profile to the engine container.
  await copyFile(new URL('../../browser-service/seccomp-chromium.json', import.meta.url), out + '/seccomp-chromium.json')
  await writeFile(out + '/manifest.json', JSON.stringify({ format: 1, componentVersion, arch, bytes, sha256: hash.digest('hex') }) + '\n')
} finally {
  await command(['rm', id]).done
  await rm(tmp, { force: true })
}
