// These snippets reference secrets supplied by the client at runtime.
export function agentConfig(format, command, args) {
  const server = { command, args }
  switch (format) {
    case 'codex':
      return ['[mcp_servers.opengtm]', 'command = ' + JSON.stringify(command),
        'args = ' + JSON.stringify(args), 'env_vars = ["OPENGTM_MCP_TOKEN"]'].join('\n')
    case 'vscode':
      return JSON.stringify({ servers: { opengtm: { type: 'stdio', ...server,
        env: { OPENGTM_MCP_TOKEN: '${env:OPENGTM_MCP_TOKEN}' } } } }, null, 2)
    case 'claude':
    case 'cursor':
      return JSON.stringify({ mcpServers: { opengtm: { ...server,
        env: { OPENGTM_MCP_TOKEN: format === 'claude' ? '${OPENGTM_MCP_TOKEN}' : '${env:OPENGTM_MCP_TOKEN}' } } } }, null, 2)
    case 'json':
      return JSON.stringify({ mcpServers: { opengtm: server } }, null, 2)
    default:
      throw new Error('Choose a configuration format: json, claude, codex, cursor, or vscode.')
  }
}

export function mcpEndpoint(input) {
  const url = new URL(input)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash)
    throw new Error('Use an HTTPS MCP endpoint or a loopback HTTP endpoint without credentials, a query, or a fragment.')
  return url.href
}

// Quote for the terminal on the machine running the client. Config-file arguments
// are JSON/TOML strings and never pass through a shell.
export function toolsCommand(command, target, powershell) {
  const quote = value => /^[A-Za-z0-9_./:-]+$/.test(value) ? value :
    "'" + value.replaceAll("'", powershell ? "''" : "'\\''") + "'"
  const executable = quote(command)
  return (powershell && executable.startsWith("'") ? '& ' : '') +
    [executable, ...target.map(quote), 'tools'].join(' ')
}
