import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const repository = 'debpalash/OpenGTM'
const releases = 'https://github.com/' + repository + '/releases'
const number = '(0|[1-9]\\d{0,5})'
const versionPattern = new RegExp('^' + number + '\\.' + number + '\\.' + number + '$')

export function parseVersion(text) {
  const match = typeof text === 'string' && versionPattern.exec(text)
  return match ? match.slice(1).map(Number) : null
}

export function compareVersions(a, b) {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) throw new TypeError('Invalid version')
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1
  return 0
}

// The repository also publishes server (v*) and mobile (mobile-v*) releases.
export function desktopVersion(tag) {
  const version = typeof tag === 'string' && tag.startsWith('desktop-v') ? tag.slice('desktop-v'.length) : ''
  return parseVersion(version) ? version : null
}

export function newestDesktopRelease(list, current) {
  if (!Array.isArray(list) || !parseVersion(current)) return null
  let best = null
  for (const item of list) {
    if (!item || item.draft !== false) continue
    const version = desktopVersion(item.tag_name)
    if (!version || compareVersions(version, best ? best.version : current) <= 0) continue
    const assets = Array.isArray(item.assets) ? item.assets.map(asset => asset?.name).filter(name => typeof name === 'string') : []
    best = { version, tag: item.tag_name, assets }
  }
  return best
}

// electron-updater reads these names from the release that is being installed.
export function manifestName({ platform, arch, packaged, appImage }) {
  if (!packaged) return null
  if (platform === 'win32' && arch === 'x64') return 'latest.yml'
  if (platform === 'linux' && appImage) return arch === 'x64' ? 'latest-linux.yml' : 'latest-linux-' + arch + '.yml'
  return null
}

export function updatePlan(release, target) {
  const page = releases + '/tag/' + release.tag
  const manifest = manifestName(target)
  if (manifest && release.assets.includes(manifest)) return { mode: 'install', page, feed: releases + '/download/' + release.tag + '/' }
  return { mode: 'notify', page }
}

export async function findUpdate(fetch, current) {
  const response = await fetch('https://api.github.com/repos/' + repository + '/releases?per_page=100', {
    headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(15000)
  })
  if (!response.ok) throw new Error('GitHub answered with HTTP ' + response.status + '.')
  return newestDesktopRelease(await response.json(), current)
}

function reason(error) {
  return String(error?.message || error).split('\n')[0].slice(0, 300)
}

export function createUpdater(host) {
  const { version, platform, settings, dialog, shell } = host
  let phase = 'idle'
  let found = null
  let plan = null
  let updater = null
  const skipFile = join(settings, 'no-update-check')
  const offeredFile = join(settings, 'update-offered')

  function set(next) {
    phase = next
    host.changed()
  }

  function ask(options) {
    const window = host.window()
    return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options)
  }

  async function check(manual) {
    if (phase === 'checking' || phase === 'downloading') return
    if (phase === 'ready') return manual ? offerRestart() : undefined
    const before = found
    set('checking')
    try {
      found = await findUpdate(host.fetch, version)
    } catch (error) {
      set(before ? 'available' : 'idle')
      if (manual) await ask({ type: 'warning', message: 'Could not check for updates', detail: reason(error) + '\n\nDesktop releases are listed at ' + releases })
      return
    }
    plan = found && updatePlan(found, host)
    set(found ? 'available' : 'idle')
    if (!found) {
      if (manual) await ask({ type: 'info', message: 'OpenGTM is up to date', detail: 'Version ' + version + ' is the newest desktop release.' })
      return
    }
    if (!manual) {
      // A launch check offers each version once. The menu item keeps showing it.
      try {
        if (readFileSync(offeredFile, 'utf8') === found.version) return
      } catch { /* Not offered yet. */ }
      try { writeFileSync(offeredFile, found.version) } catch { /* Offer again next launch. */ }
    }
    await offer()
  }

  async function offer() {
    const install = plan.mode === 'install'
    const buttons = install ? ['Download update', 'View release', 'Later'] : ['Open download page', 'Later']
    const { response } = await ask({
      type: 'info', message: 'OpenGTM ' + found.version + ' is available', buttons, defaultId: 0, cancelId: buttons.length - 1,
      detail: 'You have version ' + version + '. ' + (install
        ? 'OpenGTM stays open while the update downloads and asks again before it restarts.'
        : 'This installation cannot update itself. Download the new version from the release page and install it in place of this one.')
    })
    if (install && response === 0) return download()
    if (response < buttons.length - 1) await shell.openExternal(plan.page)
  }

  async function download() {
    const release = found
    const target = plan
    set('downloading')
    try {
      if (!updater) {
        updater = await host.loadUpdater()
        updater.autoDownload = false
        updater.autoInstallOnAppQuit = false
        updater.autoRunAppAfterInstall = true
        updater.allowDowngrade = false
        updater.disableWebInstaller = true
        updater.on('error', () => { /* Failures reach the awaited calls below. */ })
        updater.on('download-progress', progress => host.progress(Math.min(1, Math.max(0, progress.percent / 100))))
      }
      // The GitHub provider follows the repository's latest release, which is a server or mobile one.
      updater.setFeedURL({ provider: 'generic', url: target.feed, useMultipleRangeRequest: false })
      const result = await updater.checkForUpdates()
      if (!result?.isUpdateAvailable || result.updateInfo?.version !== release.version) {
        throw new Error('The release files do not describe version ' + release.version + '.')
      }
      // electron-updater compares the download with the SHA-512 in the release metadata.
      await updater.downloadUpdate()
    } catch (error) {
      host.progress(-1)
      set('available')
      const { response } = await ask({
        type: 'warning', message: 'The update could not be downloaded', detail: reason(error),
        buttons: ['Open download page', 'Close'], defaultId: 0, cancelId: 1
      })
      if (response === 0) await shell.openExternal(target.page)
      return
    }
    host.progress(-1)
    set('ready')
    await offerRestart()
  }

  async function offerRestart() {
    const { response } = await ask({
      type: 'question', message: 'OpenGTM ' + found.version + ' is ready to install',
      detail: platform === 'win32'
        ? 'OpenGTM closes its windows, runs the installer and opens again. Jobs in the local engine keep running. Engine components update the next time you open This computer, once the engine is idle.'
        : 'OpenGTM closes its windows and opens the new version.',
      buttons: ['Restart and install', 'Later'], defaultId: 0, cancelId: 1
    })
    if (response !== 0) return
    host.beforeInstall()
    updater.quitAndInstall(false, true)
  }

  function menuItems() {
    const name = found ? 'OpenGTM ' + found.version : ''
    const label = {
      idle: 'Check for updates…', checking: 'Checking for updates…',
      available: (plan?.mode === 'install' ? 'Download ' : 'Get ') + name + '…',
      downloading: 'Downloading ' + name + '…', ready: 'Restart to install ' + name + '…'
    }[phase]
    const act = () => phase === 'available' ? offer() : phase === 'ready' ? offerRestart() : check(true)
    return [
      { label, enabled: phase !== 'checking' && phase !== 'downloading', click: () => { act().catch(error => dialog.showErrorBox('Updates', reason(error))) } },
      { label: 'Check for updates on launch', type: 'checkbox', checked: !existsSync(skipFile), click: item => {
        try {
          if (item.checked) rmSync(skipFile, { force: true })
          else writeFileSync(skipFile, '')
        } catch (error) {
          dialog.showErrorBox('Updates', error.message)
        }
        host.changed()
      } }
    ]
  }

  // Source checkouts are updated with Git, so only packaged apps check by themselves.
  function checkOnLaunch() {
    return host.packaged && !existsSync(skipFile) ? check(false) : Promise.resolve()
  }

  return { check, checkOnLaunch, menuItems }
}
