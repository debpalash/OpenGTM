#!/usr/bin/env node
// Retakes the product images used by the README, docs/LAUNCH.md, apps/native/README.md and the docs landing page
// from a real running OpenGTM stack. Nothing is mocked: every frame is the current UI talking to that backend.
//
// It writes docs/assets/opengtm-*.{png,gif}, apps/docs/public/chat-workspace.webp and WebP copies of the desktop
// and mobile images in apps/docs/public/screenshots/ for the docs site.
//
// Prerequisites (from the repository root):
//   1. A fresh, disposable stack built from this checkout, e.g. on spare ports once `./scripts/install.sh
//      --no-start` has generated the secrets in `.env`:
//        PORT=127.0.0.1:47300 SETUP_TOKEN=<token> docker compose -p opengtm-shots \
//          -f docker-compose.yml -f docker-compose.lite.yml up -d --build
//      Use a stack with no admin yet: the script creates `admin`, imports the fictional CSV fixtures next to
//      this file, and installs the built-in Global 100 demo. Never point it at a workspace with real data.
//      Remove it afterwards with `docker compose -p opengtm-shots down -v`.
//   2. `bun install` in apps/web (Playwright + Chromium: `bunx playwright install chromium`).
//   3. `npm ci` in apps/native (sharp, Electron) and `npm run build:ui` there (the native-mode UI in
//      apps/native/web, used by the desktop and mobile captures).
//
// Run:
//   node scripts/screenshots/capture.mjs --base http://127.0.0.1:47300 --setup-token <token> [--only web,desktop,mobile]
//
// Web captures use Chromium at 1440x900 (stills) and 1200x800 scaled to 1000x667 (GIF frames). Desktop captures
// are the Electron window contents at 1320x880 connected to --base as a remote server; "This computer" is never
// clicked. Mobile captures are the native-mode web UI in Chromium at a 390x844 phone viewport: they are not
// captures of a physical device and must be labelled that way wherever they are used.
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const { chromium, _electron } = createRequire(join(root, 'apps/web/package.json'))('playwright')
const nativeRequire = createRequire(join(root, 'apps/native/package.json'))
const sharp = nativeRequire('sharp')

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map(part => {
  const [key, ...value] = part.trim().split(/\s+/)
  return [key, value.join(' ') || 'true']
}))
const base = (args.base || process.env.OPENGTM_SHOTS_BASE || '').replace(/\/$/, '')
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) {
  throw new Error('Pass --base http://127.0.0.1:<port> for a disposable local stack.')
}
const only = new Set((args.only || 'web,desktop,mobile').split(','))
const username = 'admin'
const password = args.password || process.env.OPENGTM_SHOTS_PASSWORD || 'screenshot-demo-passphrase'
const workspaceName = 'Northstar Growth'
const assets = join(root, 'docs/assets')
const site = join(root, 'apps/docs/public')
const fixtures = join(here, 'fixtures')
const written = []

// ── Output ──────────────────────────────────────────────────────────────────────────────────────────────────
function report(file, info) {
  written.push(`${file.slice(root.length + 1).replaceAll(sep, '/')}  ${info.width}x${info.height}  ${(statSync(file).size / 1024).toFixed(0)} KB`)
}
// Flat UI compresses well as an 8-bit palette; `gradient` keeps truecolour for the aurora backgrounds.
async function png(buffer, name, { gradient = false, width } = {}) {
  const file = join(assets, name)
  let image = sharp(buffer)
  if (width) image = image.resize({ width, kernel: 'lanczos3' })
  const info = await (gradient ? image.png({ compressionLevel: 9, effort: 10 })
    : image.png({ palette: true, colours: 256, dither: 0.5, effort: 10 })).toFile(file)
  report(file, info)
}
async function webp(buffer, file, { width, quality = 82 } = {}) {
  mkdirSync(dirname(file), { recursive: true })
  let image = sharp(buffer)
  if (width) image = image.resize({ width, kernel: 'lanczos3' })
  report(file, await image.webp({ quality, effort: 6 }).toFile(file))
}
// Step-frame GIF, like the originals: one frame per UI state with its own hold time.
async function gif(frames, name, { width = 1000, colours = 128 } = {}) {
  const file = join(assets, name)
  const scaled = await Promise.all(frames.map(frame => sharp(frame.buffer).resize({ width, kernel: 'lanczos3' }).png().toBuffer()))
  const info = await sharp(scaled, { join: { animated: true } })
    .gif({ delay: frames.map(frame => frame.ms), loop: 0, colours, dither: 0.4, effort: 10, interFrameMaxError: 4 }).toFile(file)
  report(file, { width: info.width, height: info.height / frames.length })
}

// ── Page helpers ────────────────────────────────────────────────────────────────────────────────────────────
// A frame is only taken when nothing is loading and no toast is on screen.
async function settle(page, extra = 350) {
  await page.waitForLoadState('networkidle').catch(() => {})
  await page.waitForFunction(() => !document.querySelector('.animate-spin, [aria-busy="true"], [data-sonner-toast]'), null, { timeout: 20000 })
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(extra)
}
const shot = async (page, options = {}) => { await settle(page); return page.screenshot({ animations: 'disabled', ...options }) }
const setTheme = (page, theme) => page.evaluate(value => window.OpenGTMTheme.setPreference(value), theme)

async function ensureAdmin() {
  const status = await (await fetch(base + '/auth/setup/status')).json()
  if (!status.setup_required) return
  const token = args['setup-token'] || process.env.OPENGTM_SHOTS_SETUP_TOKEN
  if (status.token_required && !token) throw new Error('This stack has no admin yet: pass --setup-token.')
  const response = await fetch(base + '/auth/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, workspace_name: workspaceName, setup_token: token }) })
  if (!response.ok) throw new Error('Setup failed: HTTP ' + response.status)
}

async function signIn(page) {
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/overview$/)
}

// Workspaces: the admin's own one holds the fictional CSV records; the Global 100 demo is its own workspace.
async function workspaces(page) {
  return page.evaluate(async () => (await (await fetch('/api/workspaces')).json()))
}
async function openWorkspace(page, id, path) {
  await page.evaluate(async target => {
    const response = await fetch('/api/workspaces/switch', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspace_id: target }) })
    if (!response.ok) throw new Error('Workspace switch failed')
    localStorage.setItem('yupcha_workspace_id', target)
  }, id)
  await page.goto(new URL(path, page.url()).href)
  await settle(page)
}
async function demoWorkspace(page) {
  let list = await workspaces(page)
  let demo = list.workspaces.find(workspace => workspace.id.startsWith('demo100-'))
  if (!demo) {
    await page.goto(new URL('/overview', page.url()).href)
    await page.getByRole('button', { name: 'Install Global 100 demo' }).click()
    await page.waitForURL(/\/companies/, { timeout: 120000 })
    await settle(page)
    list = await workspaces(page)
    demo = list.workspaces.find(workspace => workspace.id.startsWith('demo100-'))
  }
  return { demo: demo.id, own: list.workspaces.find(workspace => !workspace.id.startsWith('demo100-')).id }
}

// Drives the real import dialog. `frame` (optional) receives each state for the GIF.
async function importCsv(page, kind, file, frame = async () => {}) {
  await page.goto(`${base}/${kind}`)
  await settle(page)
  await frame(1200)
  await page.getByRole('button', { name: 'Import from Clay' }).click()
  await page.getByRole('heading', { name: /Choose file/ }).waitFor()
  await frame(1000)
  await page.locator('input[type=file]').setInputFiles(join(fixtures, file))
  await frame(1200)
  await page.getByRole('button', { name: 'Map columns' }).click()
  await page.getByRole('heading', { name: /Map columns/ }).waitFor()
  await frame(2300)
  await page.getByRole('button', { name: 'Validate rows' }).click()
  await page.getByRole('heading', { name: /Review/ }).first().waitFor()
  await frame(1900)
  await page.getByRole('button', { name: /^Import \d+ rows?$/ }).click()
  await page.getByText('Import complete').waitFor({ timeout: 60000 })
  await frame(2100)
  await page.getByRole('button', { name: 'Done' }).click()
  await settle(page)
  await frame(1300) // 11 seconds in all
}

// Column choice is a per-browser preference, set through the real Columns dialog.
async function chooseColumns(page, show, hide) {
  await page.getByRole('button', { name: 'Columns' }).click()
  const dialog = page.getByRole('dialog')
  for (const label of show) await dialog.getByLabel(label, { exact: true }).check()
  for (const label of hide) await dialog.getByLabel(label, { exact: true }).uncheck()
  await dialog.getByRole('button', { name: /^Apply/ }).click()
  await dialog.waitFor({ state: 'hidden' })
}

async function recordCount(page, kind) {
  await page.goto(`${base}/${kind}`)
  await settle(page)
  // An empty collection shows its empty state instead of a count.
  const count = await page.getByText(/^\d+ records?$/).first().textContent({ timeout: 5000 }).catch(() => '0')
  return Number(count.split(' ')[0])
}

// ── Web ─────────────────────────────────────────────────────────────────────────────────────────────────────
async function web(browser) {
  // Sign-in page, before any session exists. Reduced motion shows its illustration at rest instead of mid-animation.
  const anonymous = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-US', reducedMotion: 'reduce' })
  const login = await anonymous.newPage()
  await login.goto(base + '/login')
  await login.getByLabel('Username').waitFor()
  const loginFrame = await shot(login)
  await png(loginFrame, 'opengtm-login.png', { gradient: true })
  await anonymous.close()

  // GIF frames: 1200x800 scaled to 1000x667.
  const small = await browser.newContext({ viewport: { width: 1200, height: 800 }, colorScheme: 'dark', locale: 'en-US', reducedMotion: 'reduce' })
  const page = await small.newPage()
  await page.goto(base + '/login')
  await signIn(page)
  await setTheme(page, 'dark')
  let ids = { own: (await workspaces(page)).workspaces.find(workspace => !workspace.id.startsWith('demo100-')).id }
  await openWorkspace(page, ids.own, '/companies')
  if (await recordCount(page, 'companies') === 0) {
    await importCsv(page, 'companies', 'accounts.csv')
    await importCsv(page, 'people', 'people.csv')
  }

  await page.goto(base + '/companies')
  await settle(page)
  await chooseColumns(page, ['Industry', 'Location', 'Updated'], ['Description', 'Next action'])

  // CSV import: three new companies, mapped, reviewed and confirmed.
  const frames = []
  const hold = async ms => frames.push({ buffer: await shot(page), ms })
  await importCsv(page, 'companies', 'clay-accounts.csv', hold)
  await gif(frames, 'opengtm-import-preview.gif')

  // Records: company inspector, its people, then one person's employment history.
  frames.length = 0
  await page.goto(base + '/companies')
  await hold(1200)
  const row = page.getByRole('row', { name: /Northstar Labs/ })
  await row.hover()
  await hold(700)
  await row.getByText('Northstar Labs', { exact: true }).click()
  await page.getByRole('tab', { name: 'People' }).waitFor()
  await hold(1700)
  await page.getByRole('tab', { name: 'People' }).click()
  await page.getByText('Alex Morgan').first().waitFor()
  await hold(1800)
  await page.getByText('Alex Morgan').first().click()
  await page.getByRole('tab', { name: 'Employment' }).waitFor()
  await hold(1800)
  await page.getByRole('tab', { name: 'Employment' }).click()
  await hold(2300)
  await page.getByRole('button', { name: 'Close record' }).click()
  await hold(1500)
  await gif(frames, 'opengtm-records-preview.gif')

  ids = await demoWorkspace(page)
  await small.close()

  // Stills: 1440x900 in both themes, on the Global 100 demo.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-US', reducedMotion: 'reduce' })
  const view = await context.newPage()
  await view.goto(base + '/login')
  await signIn(view)
  const tours = { dark: [{ buffer: loginFrame, ms: 1400 }], light: [] }
  for (const theme of ['dark', 'light']) {
    const suffix = theme === 'light' ? '-light' : ''
    await setTheme(view, theme)
    await openWorkspace(view, ids.demo, '/companies')
    await view.getByText('Agricultural Bank of China').waitFor()
    const companies = await shot(view)
    await png(companies, `opengtm-workbench-preview${suffix}.png`)
    tours[theme].push({ buffer: companies, ms: 1500 })

    await view.getByText('Amazon', { exact: true }).first().click()
    await view.getByText('Outreach brief').click()
    tours[theme].push({ buffer: await shot(view), ms: 1700 })
    await view.getByRole('button', { name: 'Close record' }).click()

    await view.goto(base + '/workbooks')
    await view.getByText('Global 100 account research').first().click()
    await view.getByRole('button', { name: 'Source Engine' }).waitFor()
    const workbook = await shot(view)
    await png(workbook, `opengtm-workbook${suffix}.png`)
    tours[theme].push({ buffer: workbook, ms: 1500 })

    await view.getByRole('button', { name: 'Source Engine' }).click()
    await view.getByRole('tab', { name: 'Source', exact: true }).waitFor()
    await png(await shot(view), `opengtm-source-engine${suffix}.png`)
    await view.getByRole('tab', { name: 'Budget' }).click()
    const budget = await shot(view)
    await png(budget, `opengtm-cost-control${suffix}.png`)
    tours[theme].push({ buffer: budget, ms: 1900 })
    await view.keyboard.press('Escape')

    if (theme === 'dark') {
      // Assistant home: the README-era chat still, and a wide crop for the docs landing page.
      await view.goto(base + '/chat')
      await view.getByPlaceholder(/Message the assistant/).waitFor()
      await png(await shot(view), 'opengtm-chat.png', { gradient: true })
      // The landing page shows this one wide, so it is taken at 2x and reduced to 1600px.
      const dense = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark',
        locale: 'en-US', reducedMotion: 'reduce', storageState: await context.storageState() })
      const wide = await dense.newPage()
      await wide.goto(base + '/chat')
      await wide.getByPlaceholder(/Message the assistant/).waitFor()
      await webp(await shot(wide, { clip: { x: 240, y: 44, width: 1200, height: 500 } }), join(site, 'chat-workspace.webp'), { width: 1600, quality: 84 })
      await dense.close()
    }
  }
  await gif(tours.dark, 'opengtm-demo.gif')
  // The sign-in page has one appearance, so the light tour starts on the workbench.
  await gif(tours.light, 'opengtm-demo-light.gif')
  await context.close()
}

// ── Desktop ─────────────────────────────────────────────────────────────────────────────────────────────────
async function desktop() {
  if (!existsSync(join(root, 'apps/native/web/index.html'))) throw new Error('Run `npm run build:ui` in apps/native first.')
  const profile = await mkdtemp(join(tmpdir(), 'opengtm-shots-'))
  const app = await _electron.launch({
    executablePath: nativeRequire('electron'),
    args: [join(root, 'apps/native'), '--user-data-dir=' + profile, '--force-device-scale-factor=1']
  })
  try {
    const page = await app.firstWindow()
    await page.getByRole('heading', { name: 'Open a workspace' }).waitFor()
    // Keep the window at its default size even if the desktop maximises or snaps it.
    const frame = await app.browserWindow(page)
    const size = async () => {
      await frame.evaluate(win => { win.unmaximize(); win.setFullScreen(false); win.setContentSize(1320, 880) })
      await page.waitForFunction(() => innerWidth === 1320 && innerHeight === 880)
    }
    await size()
    await setTheme(page, 'dark')
    // Example address only: it is typed for the picture and replaced before connecting.
    await page.getByLabel('Connect to a server').fill('https://gtm.example.org')
    await page.waitForTimeout(1500)
    const picker = await page.screenshot()
    await png(picker, 'opengtm-desktop-connect.png', { gradient: true })
    await webp(picker, join(site, 'screenshots/desktop-connect.webp'))

    // Remote server only. The local engine ("This computer") is deliberately left alone.
    await page.getByLabel('Connect to a server').fill(base)
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await page.waitForURL(/\/login$/)
    await signIn(page)
    const ids = await demoWorkspace(page)
    await page.evaluate(id => localStorage.setItem('yupcha_workspace_id', id), ids.demo)
    await page.goto('opengtm-app://workspace/companies')
    await page.getByText('Agricultural Bank of China').waitFor()
    await size()
    const workspace = await shot(page)
    await png(workspace, 'opengtm-desktop-workspace.png')
    await webp(workspace, join(site, 'screenshots/desktop-workspace.webp'))

    // Quick chat, holding the prompt Ask Assistant prepares from a company record. Nothing is sent.
    await page.getByText('Amazon', { exact: true }).first().click()
    await page.getByRole('button', { name: 'Ask Assistant' }).click()
    await page.getByRole('dialog', { name: 'Quick chat', exact: true }).waitFor()
    await page.waitForFunction(() => [...document.querySelectorAll('#workspace-assistant textarea')].some(field => field.value.includes('amazon.com')))
    const chat = await shot(page)
    await png(chat, 'opengtm-desktop-quick-chat.png')
    await webp(chat, join(site, 'screenshots/desktop-quick-chat.webp'))
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  }
}

// ── Mobile (native-mode web UI at phone size) ───────────────────────────────────────────────────────────────
function serveNativeUi() {
  const dist = join(root, 'apps/native/web')
  if (!existsSync(join(dist, 'index.html'))) throw new Error('Run `npm run build:ui` in apps/native first.')
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
    '.json': 'application/json', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' }
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
    const candidate = resolve(dist, '.' + path)
    const file = candidate.startsWith(dist + sep) && extname(candidate) && existsSync(candidate) ? candidate : join(dist, 'index.html')
    response.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' })
    response.end(readFileSync(file))
  })
  return new Promise(done => server.listen(0, '127.0.0.1', () => done(server)))
}

async function mobile(browser) {
  const server = await serveNativeUi()
  const origin = 'http://127.0.0.1:' + server.address().port
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    colorScheme: 'dark', locale: 'en-US', reducedMotion: 'reduce' })
  const page = await context.newPage()
  const save = async (buffer, name, options) => {
    await png(buffer, `opengtm-mobile-${name}.png`, options)
    await webp(buffer, join(site, `screenshots/mobile-${name}.webp`))
  }
  try {
    await page.goto(origin + '/connections')
    await page.getByRole('heading', { name: 'Open a workspace' }).waitFor()
    await setTheme(page, 'dark')
    await page.getByLabel('Connect to a server').fill('https://gtm.example.org')
    await page.waitForTimeout(1500)
    await save(await page.screenshot(), 'connect', { gradient: true })

    await page.getByLabel('Connect to a server').fill(base)
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await page.waitForURL(/\/login$/)
    await page.getByLabel('Username').waitFor()
    await page.waitForTimeout(2500)
    await save(await page.screenshot(), 'sign-in', { gradient: true })

    await signIn(page)
    const ids = await demoWorkspace(page)
    await page.evaluate(id => localStorage.setItem('yupcha_workspace_id', id), ids.demo)
    await page.goto(origin + '/companies')
    await page.getByText('Agricultural Bank of China').waitFor()
    await save(await shot(page), 'companies')

    await page.getByText('Amazon', { exact: true }).first().click()
    await page.getByRole('button', { name: 'Ask Assistant' }).waitFor()
    await save(await shot(page), 'company')

    await page.getByRole('link', { name: /Draft outreach/ }).click()
    await page.waitForURL(/\/outreach/)
    await save(await shot(page), 'outreach')
  } finally {
    await context.close()
    server.close()
  }
}

await ensureAdmin()
const browser = await chromium.launch()
try {
  if (only.has('web')) await web(browser)
  if (only.has('desktop')) await desktop()
  if (only.has('mobile')) await mobile(browser)
} catch (error) {
  // Leave a picture of where a browser flow stopped (ignored by git).
  const debug = join(root, '.run/screenshots')
  mkdirSync(debug, { recursive: true })
  const pages = browser.contexts().flatMap(context => context.pages())
  await Promise.all(pages.map((page, index) => page.screenshot({ path: join(debug, `failure-${index}.png`) }).catch(() => {})))
  throw error
} finally {
  await browser.close()
}
console.log(written.join('\n'))
