// Runs the installed UI against an empty, disposable copy of the release backend.
const { _electron } = require('../../web/node_modules/playwright')
const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')

function docker(...args) {
  return execFileSync(process.env.DOCKER_CLI || 'docker', args, { encoding: 'utf8', windowsHide: true }).trim()
}

async function run() {
  const profile = await mkdtemp(path.join(tmpdir(), 'opengtm-agent-ui-'))
  let container
  let app
  try {
    // Publish only the disposable API to the host's loopback interface. All
    // other services use the same private bindings as the release runtime.
    const entry = [
      "import sys; sys.path.insert(0, '/opt/opengtm'); import engine",
      'sys.argv = sys.argv[1:]; base = engine.environment',
      "engine.environment = lambda k: dict(base(k), API_ADDR='0.0.0.0:43123')",
      'engine.main()'
    ].join('\n')
    container = docker('run', '-d', '--rm', '-p', '127.0.0.1::43123', '--entrypoint', '/usr/local/bin/python',
      'opengtm-desktop-runtime:local', '-c', entry, '/opt/opengtm/engine.py', 'serve')
    const origin = 'http://' + docker('port', container, '43123/tcp')
    const deadline = Date.now() + 90000
    while (true) {
      try { if ((await fetch(origin + '/healthz')).ok) break } catch { /* booting */ }
      if (Date.now() > deadline) throw new Error('Disposable API did not start.')
      await delay(400)
    }
    const token = docker('exec', container, '/opt/opengtm/engine.py', 'setup-token')
    const launch = () => _electron.launch({
      executablePath: process.env.OPENGTM_DESKTOP_EXE || require('electron'),
      args: [...(process.env.OPENGTM_DESKTOP_EXE ? [] : [path.resolve(__dirname, '..')]), '--user-data-dir=' + profile]
    })
    app = await launch()
    let page = await app.firstWindow()
    page.setDefaultTimeout(30000)
    await page.getByLabel('Connect to a server').fill(origin)
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await page.waitForURL(/\/setup$/)
    await page.getByLabel('Username', { exact: true }).fill('desktop-qa')
    const password = randomUUID()
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByLabel('Confirm password').fill(password)
    await page.getByLabel('Setup token').fill(token)
    await page.getByRole('button', { name: 'Create admin account' }).click()
    await page.waitForURL(url => !['/setup', '/login', '/connections'].includes(url.pathname))
    await page.goto('opengtm-app://workspace/settings?tab=providers')
    const panel = page.locator('.provider-settings')
    const firstProvider = panel.getByRole('region', { name: /provider settings$/ }).first()
    await firstProvider.waitFor()
    const words = await page.locator('.settings-page').evaluate(node => {
      const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
      const parts = []
      while (walk.nextNode()) {
        const el = walk.currentNode.parentElement
        if (!el || el.closest('.sr-only, [hidden], [aria-hidden="true"], option') || !el.getClientRects().length) continue
        parts.push(walk.currentNode.textContent)
      }
      return parts.join(' ').trim().split(/\s+/).length
    })
    console.log('Default provider Settings text:', words, 'words')
    if (process.env.OPENGTM_SETTINGS_SCREENSHOT) await page.screenshot({ path: process.env.OPENGTM_SETTINGS_SCREENSHOT })
    if (process.env.OPENGTM_BASELINE) return
    const menu = page.getByRole('button', { name: 'Workspace menu' })
    await menu.waitFor()
    if (process.platform === 'win32') {
      assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMenuBarVisible()), false)
      const chrome = await menu.evaluate(button => ({
        visible: navigator.windowControlsOverlay?.visible,
        right: button.getBoundingClientRect().right,
        available: navigator.windowControlsOverlay?.getTitlebarAreaRect().right,
        draggable: getComputedStyle(document.querySelector('.gtm-topbar')).getPropertyValue('app-region')
      }))
      assert.ok(chrome.visible && chrome.right <= chrome.available + 1 && chrome.draggable === 'drag', JSON.stringify(chrome))
    }
    const expand = firstProvider.getByRole('button', { expanded: false })
    await expand.click()
    await firstProvider.getByLabel('Model', { exact: true }).waitFor()
    await firstProvider.getByRole('button', { expanded: true }).click()
    assert.equal(await firstProvider.getByLabel('Model', { exact: true }).isVisible(), false)
    await page.goto('opengtm-app://workspace/settings?tab=agents')
    await page.getByLabel('Agent name').fill('Company reader QA')
    await page.getByRole('button', { name: 'Create read credential' }).click()
    await page.getByRole('button', { name: 'Copy credential' }).waitFor()
    await page.getByText('Company reader QA', { exact: true }).waitFor()
    await page.getByText('Connect a client', { exact: true }).click()
    assert.equal(await page.getByLabel('MCP endpoint').inputValue(), origin + '/mcp')
    const snippet = page.getByLabel('Client setup', { exact: true })
    const claude = JSON.parse(await snippet.textContent()).mcpServers.opengtm
    const bundledCli = await page.evaluate(() => window.openGTMDesktop.agentCliPath)
    assert.equal(claude.command, bundledCli || 'opengtm')
    assert.deepEqual(claude.args, ['--endpoint', origin + '/mcp', 'mcp'])
    assert.equal(claude.env.OPENGTM_MCP_TOKEN, '${OPENGTM_MCP_TOKEN}')
    await page.getByLabel('Client', { exact: true }).selectOption('codex')
    assert.ok((await snippet.textContent()).includes('env_vars = ["OPENGTM_MCP_TOKEN"]'))
    await page.getByLabel('MCP endpoint').fill('https://example.invalid/mcp?token=test')
    assert.equal(await page.getByRole('button', { name: 'Copy configuration' }).count(), 0)
    await page.getByRole('button', { name: 'Revoke', exact: true }).click()
    const confirmation = page.getByRole('button', { name: 'Revoke', exact: true }).last()
    await confirmation.click()
    await page.getByText('Company reader QA', { exact: true }).waitFor({ state: 'hidden' })
    const revoked = await page.evaluate(async () => (await (await fetch('/api/mcp/tokens')).json())[0].revoked_at)
    assert.ok(revoked)
    const restart = async () => {
      await app.close()
      app = await launch()
      page = await app.firstWindow()
      page.setDefaultTimeout(30000)
    }
    await restart()
    await page.getByTitle('Account menu', { exact: true }).waitFor()
    const active = await page.evaluate(async server => {
      const key = 'yupcha_token:' + server
      const ciphertext = localStorage.getItem(key)
      const token = window.openGTMDesktop.restoreSession(server, ciphertext)
      return {
        signedIn: (await fetch('/auth/me')).ok,
        protected: !!token && token !== ciphertext && !sessionStorage.getItem(key),
        isolated: window.openGTMDesktop.restoreSession('https://other.test', ciphertext) === null,
      }
    }, origin)
    assert.deepEqual(active, { signedIn: true, protected: true, isolated: true })
    // Expire just the disposable access token, then exercise the real refresh
    // endpoint on cold start. A stale access token cannot authenticate /auth/me.
    await page.evaluate(server => {
      const key = 'yupcha_token:' + server
      const bridge = window.openGTMDesktop
      const session = JSON.parse(bridge.restoreSession(server, localStorage.getItem(key)))
      if (!session.refresh) throw new Error('Refresh credential missing')
      session.token = 'expired.' + btoa(JSON.stringify({ exp: 1 })) + '.invalid'
      localStorage.setItem(key, bridge.protectSession(server, JSON.stringify(session)))
    }, origin)
    await restart()
    await page.getByTitle('Account menu', { exact: true }).waitFor()
    assert.ok(await page.evaluate(async () => (await fetch('/auth/me')).ok))
    await page.getByTitle('Account menu', { exact: true }).click()
    await page.getByRole('menuitem', { name: 'Sign out' }).click()
    await page.getByLabel('Username', { exact: true }).waitFor()
    await restart()
    await page.getByLabel('Username', { exact: true }).waitFor()
    assert.equal(await page.evaluate(server => localStorage.getItem('yupcha_token:' + server), origin), null)
    await page.getByLabel('Username', { exact: true }).fill('desktop-qa')
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByTitle('Account menu', { exact: true }).waitFor()
    await restart()
    await page.getByTitle('Account menu', { exact: true }).waitFor()
    await page.evaluate(server => {
      const key = 'yupcha_token:' + server
      const bridge = window.openGTMDesktop
      const session = JSON.parse(bridge.restoreSession(server, localStorage.getItem(key)))
      session.token = 'expired.' + btoa(JSON.stringify({ exp: 1 })) + '.invalid'
      session.refresh = 'expired-test-credential'
      localStorage.setItem(key, bridge.protectSession(server, JSON.stringify(session)))
    }, origin)
    await restart()
    await page.getByLabel('Username', { exact: true }).waitFor()
    assert.equal(await page.evaluate(server => localStorage.getItem('yupcha_token:' + server), origin), null)
    console.log('Remembered server, OS-protected session, cross-server isolation, and signed-out relaunch passed.')
    console.log('Packaged desktop administrator setup, workspace login, scoped credential creation and revocation passed.')
  } finally {
    try { if (app) await app.close() } finally {
      if (container) docker('rm', '-f', container)
      await rm(profile, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
run().catch(error => { console.error(error.message); process.exitCode = 1 })
