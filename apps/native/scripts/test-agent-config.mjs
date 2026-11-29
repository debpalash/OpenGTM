import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { agentConfig, mcpEndpoint, toolsCommand } from '../../web/src/features/settings/agent-config.mjs'

const run = promisify(execFile)
const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
const command = "C:\\A B\\O'Brien\\opengtm.exe"
const local = ['--profile', 'local']

test('client formats preserve paths, arguments and their respective secret references', () => {
  const args = [...local, 'mcp']
  for (const [client, key, reference] of [
    ['claude', 'mcpServers', '${OPENGTM_MCP_TOKEN}'],
    ['vscode', 'servers', '${env:OPENGTM_MCP_TOKEN}'],
    ['cursor', 'mcpServers', '${env:OPENGTM_MCP_TOKEN}']
  ]) {
    const config = JSON.parse(agentConfig(client, command, args))[key].opengtm
    assert.equal(config.command, command)
    assert.deepEqual(config.args, args)
    assert.equal(config.env.OPENGTM_MCP_TOKEN, reference)
  }
  const toml = agentConfig('codex', command, args).split('\n')
  assert.equal(JSON.parse(toml[1].slice('command = '.length)), command)
  assert.deepEqual(JSON.parse(toml[2].slice('args = '.length)), args)
  assert.equal(toml[3], 'env_vars = ["OPENGTM_MCP_TOKEN"]')
  assert.equal(toolsCommand(command, local, true), "& 'C:\\A B\\O''Brien\\opengtm.exe' --profile local tools")
  assert.equal(toolsCommand("/home/O'Brien/tools", local, false), "'/home/O'\\''Brien/tools' --profile local tools")
})

test('endpoint permits loopback HTTP and preserves the configured gateway port and path', () => {
  assert.equal(mcpEndpoint('https://TEAM.example:8443/agent/mcp'), 'https://team.example:8443/agent/mcp')
  assert.equal(mcpEndpoint('http://[::1]:43130/message'), 'http://[::1]:43130/message')
  for (const url of ['http://server.example/mcp', 'https://user:pass@team.example/mcp',
    'https://team.example/mcp?token=example', 'https://team.example/mcp#key', 'file:///test']) {
    assert.throws(() => mcpEndpoint(url))
  }
})

test('direct endpoint configs and tools work without creating a CLI profile', async t => {
  const token = 'disposable-test-token'
  const requests = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const message = JSON.parse(Buffer.concat(chunks).toString())
    requests.push({ path: request.url, auth: request.headers.authorization, method: message.method })
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [] } }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const url = 'http://127.0.0.1:' + server.address().port + '/message'
  const opts = { env: { ...process.env, OPENGTM_MCP_TOKEN: token } }
  const { stdout } = await run(process.execPath, [cli, '--endpoint', url, 'agent-config', 'claude'], opts)
  const setup = JSON.parse(stdout).mcpServers.opengtm
  assert.deepEqual(setup.args, [cli, '--endpoint', url, 'mcp'])
  assert.ok(!stdout.includes(token))
  const listing = await run(process.execPath, [cli, '--endpoint', url, 'tools'], opts)
  assert.deepEqual(JSON.parse(listing.stdout).result, { tools: [] })
  assert.deepEqual(requests, [{ path: '/message', auth: 'Bearer ' + token, method: 'tools/list' }])
})
