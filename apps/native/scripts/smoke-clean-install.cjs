// Drives an installed OpenGTM desktop through the clean-machine journey, one phase per run:
//   picker         the window opens on the connection picker
//   local-setup    This computer: import and start the engine, create the administrator and workspace,
//                  import a CSV and export it
//   local-verify   reopen This computer and export the same records again
//   remote-setup   connect to OPENGTM_TEST_SERVER, create its administrator with OPENGTM_SETUP_TOKEN,
//                  import a CSV and export it
//   remote-verify  reopen the remote server and export the same records again
// OPENGTM_DESKTOP_EXE is the installed executable and OPENGTM_SMOKE_PASSWORD the account password.
// Exports and screenshots are written to OPENGTM_SMOKE_OUT. The default Electron profile is used unless
// OPENGTM_SMOKE_PROFILE names another directory. Run it only on a disposable machine: local-setup claims
// the local engine of the signed-in Windows user.
const { _electron } = require('../../web/node_modules/playwright')
const { copyFile, mkdir, readFile } = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')

const phase = process.argv[2]
const phases = ['picker', 'local-setup', 'local-verify', 'remote-setup', 'remote-verify']
const exe = process.env.OPENGTM_DESKTOP_EXE
const out = path.resolve(process.env.OPENGTM_SMOKE_OUT || 'clean-install-out')
const password = process.env.OPENGTM_SMOKE_PASSWORD
const username = 'clean-install-qa'
const app = 'opengtm-app://workspace'
const local = 'http://127.0.0.1:43123'
const remote = phase?.startsWith('remote') ? new URL(process.env.OPENGTM_TEST_SERVER || '').origin : null
const target = remote || local
const kind = remote ? 'remote' : 'local'
const other = remote ? 'local' : 'remote'
// Importing the bundled distribution and the first database start take minutes on a small machine.
const startTimeout = Number(process.env.OPENGTM_SMOKE_START_TIMEOUT || 20 * 60000)
const rows = 5
const company = (owner, index) => `Clean Install ${owner} ${index}`

async function launch() {
  const args = process.env.OPENGTM_SMOKE_PROFILE ? ['--user-data-dir=' + process.env.OPENGTM_SMOKE_PROFILE] : []
  const electron = await _electron.launch({ executablePath: exe, args, timeout: 60000 })
  await electron.evaluate(({ session }, directory) => {
    globalThis.smokeDownloads = []
    session.defaultSession.on('will-download', (_event, item) => {
      const file = directory + '\\' + item.getFilename()
      item.setSavePath(file)
      item.once('done', (_done, state) => globalThis.smokeDownloads.push({ file, state }))
    })
  }, out)
  const page = await electron.firstWindow()
  page.setDefaultTimeout(30000)
  page.on('pageerror', error => console.error('Page error:', error.message))
  return { electron, page }
}

// Returns '/setup', '/login' or 'workspace' once the window has left the connection picker for the target.
async function connect(page) {
  const started = Date.now()
  let chosen = false
  while (Date.now() - started < startTimeout) {
    try {
      const url = new URL(page.url())
      if (url.pathname === '/setup' || url.pathname === '/login') break
      if (url.pathname !== '/connections' && await page.getByTitle('Account menu', { exact: true }).count()) break
      if (url.pathname === '/connections') {
        const alert = page.locator('main.gtm-connections p[role=alert]')
        if (await alert.count()) throw new Error('Connection failed: ' + await alert.first().innerText())
        const busy = await page.locator('main.gtm-connections p[role=status]').count()
        if (!busy && !chosen && Date.now() - started > 3000) {
          // The app can be reopening this connection by itself and leave the picker after the checks above.
          // Give up quickly on a control that is gone or disabled, and look at the window again.
          const wait = { timeout: 5000 }
          if (remote) {
            await page.getByLabel('Connect to a server').fill(remote, wait)
            await page.getByRole('button', { name: 'Connect', exact: true }).click(wait)
          } else await page.getByRole('button', { name: /This computer/ }).click(wait)
          chosen = true
          console.log('Opening ' + target)
        }
      }
    } catch (error) {
      // The window navigates between these probes. Look again on the next page.
      const moved = error.name === 'TimeoutError' || /context|navigat|closed/i.test(error.message)
      if (!moved || /Connection failed/.test(error.message)) throw error
    }
    await delay(500)
  }
  const active = await page.evaluate(() => sessionStorage.getItem('opengtm.connection'))
  assert.equal(active, target, 'The window opened ' + active + ' in place of ' + target)
  const pathname = new URL(page.url()).pathname
  return pathname === '/setup' || pathname === '/login' ? pathname : 'workspace'
}

async function importCompanies(page) {
  await page.goto(app + '/companies?import=1')
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  const csv = ['name,domain,industry']
  for (let index = 1; index <= rows; index++) csv.push(`${company(kind, index)},clean-install-${kind}-${index}.example,Software`)
  await dialog.getByLabel('Import file').setInputFiles({
    name: 'clean-install-companies.csv', mimeType: 'text/csv', buffer: Buffer.from(csv.join('\n'))
  })
  await dialog.getByRole('button', { name: /^Map columns/ }).click()
  await dialog.getByRole('button', { name: /^Validate rows/ }).click()
  await dialog.getByRole('button', { name: new RegExp('^Import ' + rows + ' rows') }).click()
  await dialog.getByText(/Import (complete|confirmed)/).first().waitFor()
  await page.screenshot({ path: path.join(out, phase + '-imported.png') })
  console.log('Imported ' + rows + ' companies from a CSV file.')
}

async function exportCompanies(electron, page) {
  await page.goto(app + '/companies')
  await electron.evaluate(() => { globalThis.smokeDownloads.length = 0 })
  const answered = page.waitForResponse(response => new URL(response.url()).pathname === '/api/records/company/export')
  await page.getByRole('button', { name: 'More companies actions' }).click()
  await page.getByRole('menuitem', { name: 'Export table CSV' }).click()
  const response = await answered
  assert.equal(new URL(response.url()).origin, target)
  assert.equal(response.status(), 200)
  let saved
  for (let attempt = 0; attempt < 60 && !saved; attempt++) {
    saved = (await electron.evaluate(() => globalThis.smokeDownloads))[0]
    if (!saved) await delay(250)
  }
  assert.equal(saved?.state, 'completed', 'The exported CSV was not saved')
  const file = path.join(out, phase + '-companies.csv')
  await copyFile(saved.file, file)
  const text = await readFile(file, 'utf8')
  for (let index = 1; index <= rows; index++) {
    assert.ok(text.includes(company(kind, index)), 'The export is missing ' + company(kind, index))
    assert.ok(!text.includes(company(other, index)), 'The export contains a record of the ' + other + ' backend')
  }
  console.log('Exported ' + file + ' with the ' + rows + ' imported companies.')
}

async function run() {
  if (!phases.includes(phase) || !exe) throw new Error('Usage: OPENGTM_DESKTOP_EXE=... node smoke-clean-install.cjs ' + phases.join('|'))
  if (phase !== 'picker' && !(password?.length >= 12)) throw new Error('Set OPENGTM_SMOKE_PASSWORD to at least 12 characters.')
  await mkdir(out, { recursive: true })
  const { electron, page } = await launch()
  try {
    if (phase === 'picker') {
      await page.getByRole('heading', { name: 'Open a workspace' }).waitFor()
      await page.getByRole('button', { name: /This computer/ }).waitFor()
      await page.getByLabel('Connect to a server').waitFor()
      assert.equal(new URL(page.url()).pathname, '/connections')
      assert.equal(await electron.evaluate(({ app }) => app.isPackaged), true)
      console.log('OpenGTM ' + await electron.evaluate(({ app }) => app.getVersion()) + ' opened the connection picker.')
      await page.screenshot({ path: path.join(out, 'picker.png') })
      return
    }
    const landed = await connect(page)
    const setup = phase.endsWith('-setup')
    if (setup) {
      assert.equal(landed, '/setup', 'Expected a backend without an administrator')
      await page.getByLabel('Username', { exact: true }).fill(username)
      await page.getByLabel('Password', { exact: true }).fill(password)
      await page.getByLabel('Confirm password').fill(password)
      await page.getByLabel('Workspace name (optional)').fill('Clean install ' + kind)
      // This computer proves first-run ownership inside the engine. A server asks for its setup token.
      if (remote) await page.getByLabel('Setup token').fill(process.env.OPENGTM_SETUP_TOKEN || '')
      else assert.equal(await page.getByLabel('Setup token').count(), 0)
      await page.getByRole('button', { name: 'Create admin account' }).click()
    } else {
      assert.notEqual(landed, '/setup', 'The administrator is gone')
      if (landed === '/login') {
        if (process.env.OPENGTM_SMOKE_EXPECT_SESSION) throw new Error('The saved session was not restored')
        await page.getByLabel('Username', { exact: true }).fill(username)
        await page.getByLabel('Password', { exact: true }).fill(password)
        await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      }
      console.log(landed === '/login' ? 'Signed in again.' : 'The saved session was restored.')
    }
    await page.getByTitle('Account menu', { exact: true }).waitFor()
    if (setup) {
      console.log('Created the administrator and workspace on ' + target)
      await importCompanies(page)
    }
    await exportCompanies(electron, page)
  } catch (error) {
    for (const [index, window] of electron.windows().entries()) {
      console.error('Window ' + index + ' at ' + window.url())
      await window.screenshot({ path: path.join(out, phase + '-failure-' + index + '.png') }).catch(() => {})
    }
    throw error
  } finally {
    // The engine outlives the app. Do not let a window that will not close hold the run open.
    const closed = await Promise.race([electron.close().then(() => true), delay(20000)])
    if (!closed) {
      console.error('The app did not quit within 20 seconds and was ended.')
      electron.process().kill()
    }
  }
}
// Exit explicitly: a started engine inherits this process's handles and would keep the event loop waiting.
run().then(() => process.exit(0), error => { console.error(error); process.exit(1) })
