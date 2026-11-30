import { createContainerBackend } from './container.mjs'
import { createWslBackend } from './wsl.mjs'

// One backend per operating system runs the bundled engine archive.
// Windows imports it into WSL 2. Linux runs it with Docker or Podman.
// macOS uses the same container backend, held back until it is qualified on Apple hardware.
export function chooseBackend({ platform = process.platform, arch = process.arch, env = process.env } = {}) {
  const forced = env.OPENGTM_ENGINE_BACKEND
  if (forced === 'container' || forced === 'wsl') return { id: forced }
  if (platform === 'win32') return arch === 'x64' ? { id: 'wsl' } : { reason: 'This local engine requires x64 Windows and WSL 2.' }
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64')) return { id: 'container' }
  if (platform === 'darwin' && arch === 'arm64' && env.OPENGTM_EXPERIMENTAL_LOCAL_ENGINE === '1') return { id: 'container' }
  return { reason: 'The local engine is not available on this operating system yet. Connect to a server instead.' }
}

export function createBackend(options = {}) {
  const choice = chooseBackend(options)
  if (!choice.id) throw new Error(choice.reason)
  return choice.id === 'wsl' ? createWslBackend(options) : createContainerBackend(options)
}
