// Requires the repository development server and a provisioned local engine.
const { _electron } = require('../../web/node_modules/playwright')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

async function run() {
  const profile = await mkdtemp(path.join(tmpdir(), 'opengtm-ui-'))
  const app = await _electron.launch({
    executablePath: process.env.OPENGTM_DESKTOP_EXE || require('electron'),
    args: [...(process.env.OPENGTM_DESKTOP_EXE ? [] : [path.resolve(__dirname, '..')]), '--user-data-dir=' + profile],
    timeout: 40000
  })
  try {
    const page = await app.firstWindow()
    page.on('pageerror', e => console.error(e.message))
    await page.getByRole('heading', { name: 'Open a workspace' }).waitFor()
    await page.getByLabel('Connect to a server').fill(process.env.OPENGTM_TEST_SERVER || 'http://127.0.0.1:3000')
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await page.waitForURL(/\/(setup|login)$/)
    await page.getByRole('button', { name: 'Switch server' }).click()
    await page.getByRole('button', { name: /This computer/ }).click()
    await page.waitForURL(/\/(setup|login)$/)
    if (await page.evaluate(() => sessionStorage.getItem('opengtm.connection')) !== 'http://127.0.0.1:43123')
      throw new Error('Local profile was not selected')
    if (new URL(page.url()).pathname === '/setup') {
      await page.getByLabel('Confirm password').waitFor()
      assert.equal(await page.getByLabel('Setup token').count(), 0)
      // Invalid fields exercise the native setup proof without claiming the real instance.
      assert.equal(await page.evaluate(async () =>
        (await window.openGTMDesktop.setupLocalAdmin({ username: '', password: '' })).status), 422)
    }
    const next = app.waitForEvent('window')
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items[0].click())
    const second = await next
    const remote = process.env.OPENGTM_TEST_SERVER || 'http://127.0.0.1:3000'
    await second.getByLabel('Connect to a server').fill(remote)
    await second.getByRole('button', { name: 'Connect', exact: true }).click()
    await second.waitForURL(/\/(setup|login)$/)
    await assert.rejects(second.evaluate(() => window.openGTMDesktop.setupLocalAdmin({ username: '', password: '' })),
      /Open This computer/)
    // Intercept only this synthetic probe so QA credentials never reach a real server.
    for (const [window, origin, marker] of [[page, 'http://127.0.0.1:43123', 'A'], [second, remote, 'B']]) {
      await window.route(origin + '/api/profile-probe', route => {
        assert.equal(route.request().headers().authorization, 'Bearer qa-' + marker)
        return route.fulfill({ json: { marker }, headers: { 'Access-Control-Allow-Origin': '*' } })
      })
      await window.evaluate(([o, m]) => sessionStorage.setItem('yupcha_token:' + o, 'qa-' + m), [origin, marker])
    }
    const results = await Promise.all([page, second].map(window => window.evaluate(async () =>
      (await (await fetch('/api/profile-probe')).json()).marker)))
    assert.deepEqual(results, ['A', 'B'])
    console.log('Local and remote authentication flows and simultaneous profile isolation passed.')
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
