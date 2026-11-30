import { readFile } from 'node:fs/promises'
import { chooseBackend, createBackend } from './engine/select.mjs'

// The local engine interface used by the desktop window and the CLI. How the bundled
// archive runs on each operating system is private to the backends in ./engine.
let backend
let starting
const selected = () => backend ??= createBackend()

export const localEngineSupported = options => !!chooseBackend(options).id
export const localEngineTitle = () => selected().title

export async function provision(resources, data) {
  return selected().provision(resources, data)
}

export function startEngine(resources, data) {
  if (!starting) starting = Promise.resolve().then(() => selected().start(resources, data)).finally(() => { starting = undefined })
  return starting
}

export async function setupLocalAdmin({ username, password, workspace_name }) {
  await selected().owned()
  const script = await readFile(new URL('./setup.py', import.meta.url), 'utf8')
  try { return JSON.parse(await selected().program(script, JSON.stringify({ username, password, workspace_name }))) }
  catch { throw new Error('Local setup could not reach the engine. Reopen This computer and try again.') }
}

export async function engineAction(action) {
  if (!['status', 'setup-token', 'stop', 'resume-restored-jobs'].includes(action)) throw new Error('Unknown engine command')
  return selected().action(action)
}

// Child processes inside the engine with piped standard input and output.
export const maintenanceProcess = (action, options) => selected().maintenance(action, options)
export const mcpProcess = () => selected().mcp()
