// Linux: opens the desktop app from source and chooses This computer twice. Without a container
// runtime the picker must name what to install and keep remote connections usable. With one, the
// app imports and starts the engine and reaches first-run setup on it.
// Requires the built UI (npm run build:ui), the engine archive and Docker or Podman.
// It uses the real engine names and port 43123, so run it on a disposable machine.
const { _electron } = require('../../web/node_modules/playwright')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

async function open(env, visit) {
  const profile = await mkdtemp(path.join(tmpdir(), 'opengtm-ui-'))
  const app = await _electron.launch({
    executablePath: require('electron'),
    args: [path.resolve(__dirname, '..'), '--user-data-dir=' + profile, ...(process.env.CI ? ['--no-sandbox'] : [])],
    env: { ...process.env, ...env }, timeout: 40000
  })
  try {
    const page = await app.firstWindow()
    page.on('pageerror', e => console.error(e.message))
    await page.getByRole('heading', { name: 'Open a workspace' }).waitFor()
    await visit(page)
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function run() {
  await open({ OPENGTM_CONTAINER_CLI: 'opengtm-absent-runtime' }, async page => {
    await page.getByRole('button', { name: /This computer/ }).click()
    const alert = page.getByRole('alert')
    await alert.waitFor()
    const text = await alert.textContent()
    assert.match(text, /^This computer needs a container runtime for the local engine\. Install Docker Engine \(https:\/\/docs\.docker\.com\/engine\/install\/\) or Podman/)
    assert.equal(await page.getByRole('button', { name: 'Connect', exact: true }).isEnabled(), true)
  })
  await open({}, async page => {
    await page.getByRole('button', { name: /This computer/ }).click()
    await page.waitForURL(/\/(setup|login)$/, { timeout: 900000 })
    assert.equal(await page.evaluate(() => sessionStorage.getItem('opengtm.connection')), 'http://127.0.0.1:43123')
    assert.equal(new URL(page.url()).pathname, '/setup')
    await page.getByLabel('Confirm password').waitFor()
    assert.equal(await page.getByLabel('Setup token').count(), 0)
    assert.equal(await page.evaluate(async () =>
      (await window.openGTMDesktop.setupLocalAdmin({ username: '', password: '' })).status), 422)
  })
  console.log('The missing-runtime message and first-run setup on the Linux local engine passed.')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
