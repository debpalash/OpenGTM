// Run against the built native UI. The desktop is launched with a disposable profile.
const assert = require('node:assert/strict')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { _electron } = require('../../web/node_modules/playwright')

async function run() {
  const profile = await mkdtemp(path.join(tmpdir(), 'opengtm-quick-chat-'))
  const desktop = await _electron.launch({
    executablePath: require('electron'), args: [path.resolve(__dirname, '..'), '--user-data-dir=' + profile]
  })
  try {
    const first = await desktop.firstWindow()
    await first.getByRole('heading', { name: 'Open a workspace' }).waitFor()
    const menuAction = label => desktop.evaluate(({ Menu }, name) => {
      const entry = Menu.getApplicationMenu().items[0].submenu.items.find(item => item.label === name)
      if (!entry) throw Error('Missing menu action: ' + name)
      entry.click()
    }, label)
    const observe = page => page.evaluate(() => {
      window.quickChatCount = 0
      window.unsubscribeQuickChat = window.openGTMDesktop.onQuickChat(() => { window.quickChatCount++ })
    })
    await observe(first)
    await menuAction('Quick chat')
    await first.waitForFunction(() => window.quickChatCount === 1)
    await first.getByRole('heading', { name: 'Open a workspace' }).waitFor()
    assert.equal(desktop.windows().length, 1)
    assert.equal(await first.evaluate(() => sessionStorage.getItem('opengtm.connection')), null)

    const opened = desktop.waitForEvent('window')
    await menuAction('New connection window')
    const second = await opened
    await second.getByRole('heading', { name: 'Open a workspace' }).waitFor()
    await observe(second)
    // Select the second window, then hide it as the tray would.
    const windowHandle = await desktop.browserWindow(second)
    await windowHandle.evaluate(win => { win.focus(); win.hide() })
    await menuAction('Quick chat')
    await second.waitForFunction(() => window.quickChatCount === 1)
    assert.equal(await windowHandle.evaluate(win => win.isVisible()), true)
    assert.equal(await first.evaluate(() => window.quickChatCount), 1)
    await second.evaluate(() => window.unsubscribeQuickChat())
    await menuAction('Quick chat')
    assert.equal(await second.evaluate(() => window.quickChatCount), 1)
    assert.equal(desktop.windows().length, 2)
    assert.equal(await desktop.evaluate(({ globalShortcut }) =>
      globalShortcut.isRegistered('CommandOrControl+Shift+Space')), false)

    // Give only this window a synthetic authenticated workspace. All server
    // requests are intercepted so the smoke runs without Docker or credentials.
    const origin = 'http://127.0.0.1:46173'
    const writes = []
    await second.route(origin + '/**', route => {
      const request = route.request()
      const pathname = new URL(request.url()).pathname
      if (request.method() === 'POST') writes.push(pathname)
      const responses = {
        '/auth/me': { id: 1, username: 'qa', role: 'admin', is_admin: true },
        '/auth/setup/status': { setup_required: false },
        '/api/settings/llm-usage': { providers: [], today_calls: 0, today_tokens: 0, all_time_calls: 0, all_time_tokens: 0 },
        '/api/workspaces': { active_id: 'qa', workspaces: [{ id: 'qa', name: 'QA', slug: 'qa' }] }
      }
      return route.fulfill({ json: responses[pathname] ?? [], headers: {
        'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
      } })
    })
    await second.evaluate(server => {
      sessionStorage.setItem('opengtm.connection', server)
      sessionStorage.setItem('yupcha_token:' + server, 'qa-test-token')
    }, origin)
    await second.goto('opengtm-app://workspace/settings?tab=agents')
    await second.getByRole('button', { name: 'Open quick chat', exact: true }).waitFor()
    // An offline tool is not a workspace and cannot receive the assistant shortcut.
    const toolOpened = desktop.waitForEvent('window')
    await menuAction('Clean CSV')
    const tool = await toolOpened
    await tool.getByRole('heading', { name: 'CSV cleaner' }).waitFor()
    await menuAction('Quick chat')
    await second.getByRole('dialog', { name: 'Quick chat', exact: true }).waitFor()
    assert.equal(await tool.getByRole('dialog', { name: 'Quick chat' }).count(), 0)
    await tool.close()
    assert.equal(new URL(second.url()).pathname, '/settings')
    await first.getByRole('heading', { name: 'Open a workspace' }).waitFor()
    assert.equal(desktop.windows().length, 2)
    assert.equal(writes.filter(pathname => pathname.includes('/conversation')).length, 0)
    const shortcutResult = await desktop.evaluate(({ Menu, globalShortcut, dialog }) => {
      const setting = () => Menu.getApplicationMenu().items[0].submenu.items.find(
        item => item.label.startsWith('Global quick chat shortcut'))
      // An occupied key on the host should keep the desktop usable without a modal in this smoke.
      const showErrorBox = dialog.showErrorBox
      let message
      dialog.showErrorBox = (_title, detail) => { message = detail }
      try {
        setting().click()
        const registered = globalShortcut.isRegistered('CommandOrControl+Shift+Space')
        const checked = setting().checked
        if (checked) setting().click()
        return { registered, checked, disabled: !globalShortcut.isRegistered('CommandOrControl+Shift+Space'), message }
      } finally { dialog.showErrorBox = showErrorBox }
    })
    if (shortcutResult.message) {
      assert.match(shortcutResult.message, /unavailable/)
      assert.equal(shortcutResult.checked, false)
    } else {
      assert.ok(shortcutResult.registered && shortcutResult.checked)
    }
    assert.equal(shortcutResult.disabled, true)
    console.log(shortcutResult.registered ? 'Global shortcut registered and unregistered.' : 'Occupied global shortcut handled.')
    console.log('Quick chat opened the current workspace assistant, restored the selected window, and preserved signed-out state.')
  } finally {
    await desktop.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  }
}

run().catch(error => { console.error(error); process.exitCode = 1 })
