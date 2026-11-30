#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backup, restore } from './desktop/backup.mjs'
import { importServer } from './desktop/server-import.mjs'
import { distro, engineAction, provision, startEngine } from './desktop/engine.mjs'
import { homedir } from 'node:os'
import { createInterface } from 'node:readline'
import { agentConfig, mcpEndpoint } from '../web/src/features/settings/agent-config.mjs'

const usage = `OpenGTM agent CLI
  opengtm profile add NAME https://server.example/mcp
  opengtm profile list
  opengtm engine start|status|stop|resume-restored-jobs
  opengtm engine backup|restore FILE
  opengtm engine import-server DUMP ENV_FILE
  opengtm --profile NAME tools
  opengtm --profile NAME agent-config [json|claude|codex|cursor|vscode]
  opengtm --profile NAME agent claude "Summarize company ID ..."
  opengtm --profile NAME call TOOL '{"key":"value"}'
  opengtm --profile NAME mcp
Use --endpoint URL in place of --profile NAME for a remote MCP endpoint.
Use "local" for the running Windows desktop engine. Supply OPENGTM_MCP_TOKEN
from the target workspace. The mcp command serves JSON-RPC on standard I/O.`
const dir = join(process.env.APPDATA || process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'OpenGTM')
const profileFile = join(dir, 'agent-connections.json')
function enginePaths() {
  const packaged = dirname(process.execPath)
  const resources = existsSync(join(packaged, 'manifest.json')) ? packaged : fileURLToPath(new URL('./engine/dist/', import.meta.url))
  return [resources, join(process.env.LOCALAPPDATA || dir, 'OpenGTM')]
}
const profiles = () => existsSync(profileFile) ? JSON.parse(readFileSync(profileFile, 'utf8')) : {}
async function drive() {
  const args = process.argv.slice(2)
  if (!args.length || args.includes('--help')) { console.log(usage); return }
  if (args[0] === 'engine') {
    const [, action, file, envFile] = args
    if (action === 'start') {
      console.log(await startEngine(...enginePaths()))
    } else if (action === 'backup' || action === 'restore') {
      const password = process.env.OPENGTM_BACKUP_PASSPHRASE
      if (!file || !password || password.length < 12) throw new Error('Supply FILE and OPENGTM_BACKUP_PASSPHRASE (at least 12 characters).')
      if (action === 'restore') await provision(...enginePaths())
      await (action === 'backup' ? backup : restore)(file, password)
      console.log(action === 'backup' ? 'Backup complete.' : 'Restore staged. Start the engine to review it with jobs paused.')
    } else if (action === 'import-server') {
      if (!file || !envFile) throw new Error('Supply the pg_dump -Fc archive of the server and its .env file.')
      await provision(...enginePaths())
      const { schema, tables } = await importServer(file, envFile)
      const names = Object.keys(tables).sort()
      for (const name of names) console.log(name + '=' + tables[name])
      console.log('Server import staged: ' + names.length + ' tables, schema version ' + schema.server +
        (schema.desktop === schema.server ? '' : ' upgraded to ' + schema.desktop) +
        '. Start the engine to review it with jobs paused.')
    } else if (['status', 'stop', 'resume-restored-jobs'].includes(action)) {
      console.log(await engineAction(action))
    } else throw new Error(usage)
    return
  }
  if (args[0] === 'profile') {
    const saved = profiles()
    if (args[1] === 'list') { console.log(JSON.stringify({ local: 'Windows desktop engine', ...saved }, null, 2)); return }
    const [,, name, url] = args
    if (args[1] !== 'add' || !/^[a-z][a-z0-9-]{0,63}$/.test(name || '') || name === 'local' || !url) throw new Error(usage)
    const next = { ...saved, [name]: mcpEndpoint(url) }
    mkdirSync(dir, { recursive: true })
    const tmp = profileFile + '.' + process.pid
    writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 })
    renameSync(tmp, profileFile)
    return
  }
  const mode = args.shift()
  const value = args.shift()
  if (!['--profile', '--endpoint'].includes(mode) || !value) throw new Error(usage)
  const direct = mode === '--endpoint'
  const target = direct ? mcpEndpoint(value) : value
  const command = args.shift()
  if (!['mcp', 'tools', 'call', 'agent-config', 'agent'].includes(command)) throw new Error(usage)
  const local = !direct && target === 'local'
  const saved = !local && !direct ? profiles() : {}
  if (!local && !direct && !Object.hasOwn(saved, target)) throw new Error('Unknown connection profile.')
  const targetArgs = [mode, target, 'mcp']
  const cliArgs = import.meta.url.startsWith('file:') && !process.execPath.toLowerCase().endsWith('opengtm.exe')
    ? [fileURLToPath(import.meta.url), ...targetArgs] : targetArgs
  if (command === 'agent-config') { console.log(agentConfig(args[0] ?? 'json', process.execPath, cliArgs)); return }
  const token = process.env.OPENGTM_MCP_TOKEN
  if (!token || /[\r\n]/.test(token)) throw new Error('Set OPENGTM_MCP_TOKEN to a workspace MCP credential.')
  if (command === 'agent') {
    const [provider, prompt] = args
    if (provider !== 'claude' || !prompt) throw new Error(usage)
    const child = spawn(process.platform === 'win32' ? 'claude.exe' : 'claude',
      ['--print', '--strict-mcp-config', '--tools', '', '--allowedTools', 'mcp__opengtm__get_company',
        '--mcp-config', agentConfig('json', process.execPath, cliArgs), '--', prompt], { stdio: 'inherit', shell: false })
    await new Promise((resolve, reject) => {
      child.on('error', reject)
      child.on('close', code => code === 0 ? resolve() : reject(new Error('Agent exited with status ' + code)))
    })
    return
  }
  const one = command === 'mcp' ? null : { jsonrpc: '2.0', id: 1,
    method: command === 'tools' ? 'tools/list' : 'tools/call',
    params: command === 'tools' ? {} : { name: args[0], arguments: JSON.parse(args[1] || '{}') } }
  if (command === 'call' && !args[0]) throw new Error(usage)
  if (local) {
    if (process.platform !== 'win32') throw new Error('The bundled local engine requires Windows.')
    const exe = join(process.env.SystemRoot || 'C:/Windows', 'System32', 'wsl.exe')
    const child = spawn(exe, ['-d', distro, '-u', 'root', '--exec', '/opt/opengtm/engine.py', 'mcp'],
      { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
    child.stdin.on('error', e => { if (e.code !== 'EPIPE') console.error(e.message) })
    child.stdout.pipe(process.stdout)
    child.stdin.write(token + '\n')
    if (one) child.stdin.end(JSON.stringify(one) + '\n')
    else process.stdin.pipe(child.stdin)
    await new Promise((resolve, reject) => {
      child.on('error', reject)
      child.on('close', code => code === 0 ? resolve() : reject(new Error('Local MCP exited with status ' + code)))
    })
    return
  }
  const url = direct ? target : mcpEndpoint(saved[target])
  async function send(message) {
    const r = await fetch(url, { method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify(message), signal: AbortSignal.timeout(180000) })
    if (!r.ok) throw new Error('MCP endpoint returned HTTP ' + r.status)
    if (r.status === 202 || r.status === 204) return
    const reply = await r.json()
    if (reply !== null) process.stdout.write(JSON.stringify(reply) + '\n')
  }
  if (one) await send(one)
  else for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (line.trim()) await send(JSON.parse(line))
  }
}
drive().catch(e => { console.error(e.message); process.exitCode = 1 })
