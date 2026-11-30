import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { compareVersions, createUpdater, desktopVersion, findUpdate, manifestName, newestDesktopRelease, parseVersion, updatePlan } from '../desktop/updates.mjs'

const release = (tag_name, assets = [], extra = {}) => ({ tag_name, draft: false, prerelease: true, assets: assets.map(name => ({ name })), ...extra })
const windows = { platform: 'win32', arch: 'x64', packaged: true, appImage: false }
const page = 'https://github.com/debpalash/OpenGTM/releases/tag/desktop-v0.1.21'

test('versions compare numerically and reject anything but three plain numbers', () => {
  assert.equal(compareVersions('0.1.9', '0.1.10'), -1)
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1)
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1)
  assert.equal(compareVersions('0.1.20', '0.1.20'), 0)
  for (const text of ['1.2', '1.2.3.4', 'v1.2.3', '1.2.3-beta.1', '01.2.3', '1.2.x', '', ' 1.2.3', '1.2.3\n', '1.2.9999999', null, 123]) {
    assert.equal(parseVersion(text), null, String(text))
  }
  assert.throws(() => compareVersions('1.2.3', 'latest'), TypeError)
})

test('only published desktop tags newer than this version are offered', () => {
  for (const tag of ['v3.0.0', 'mobile-v0.1.21', 'desktop-0.1.21', 'desktop-v0.1.21-rc.1', 'Desktop-v0.1.21', 'xdesktop-v0.1.21', 'desktop-v0.1.21/../x', undefined]) {
    assert.equal(desktopVersion(tag), null, String(tag))
  }
  assert.equal(desktopVersion('desktop-v0.1.21'), '0.1.21')
  const list = [
    release('mobile-v0.9.0'), release('v3.0.0', [], { prerelease: false }),
    release('desktop-v0.1.21', ['latest.yml', 'OpenGTM-0.1.21-Windows-x64.exe']),
    release('desktop-v0.1.22', ['latest.yml'], { draft: true }), release('desktop-v0.1.23', ['latest.yml'], { draft: undefined }),
    release('desktop-v0.1.9'), release('desktop-v0.1.20'), null, { tag_name: 7, draft: false }
  ]
  assert.deepEqual(newestDesktopRelease(list, '0.1.20'), { version: '0.1.21', tag: 'desktop-v0.1.21', assets: ['latest.yml', 'OpenGTM-0.1.21-Windows-x64.exe'] })
  assert.equal(newestDesktopRelease(list, '0.1.21'), null)
  assert.equal(newestDesktopRelease(list, '0.2.0'), null)
  assert.equal(newestDesktopRelease([release('desktop-v0.1.21'), release('desktop-v0.3.0'), release('desktop-v0.2.5')], '0.1.20').version, '0.3.0')
  assert.equal(newestDesktopRelease({ message: 'API rate limit exceeded' }, '0.1.20'), null)
  assert.equal(newestDesktopRelease(list, 'development'), null)
})

test('only installed Windows and AppImage builds install a release that carries their metadata', () => {
  const linux = { platform: 'linux', arch: 'x64', packaged: true, appImage: true }
  assert.equal(manifestName(windows), 'latest.yml')
  assert.equal(manifestName(linux), 'latest-linux.yml')
  assert.equal(manifestName({ ...linux, arch: 'arm64' }), 'latest-linux-arm64.yml')
  for (const target of [
    { ...windows, packaged: false }, { ...windows, arch: 'arm64' }, { ...linux, appImage: false }, { ...linux, packaged: false },
    { platform: 'darwin', arch: 'arm64', packaged: true, appImage: false }, { platform: 'darwin', arch: 'x64', packaged: true, appImage: false }
  ]) assert.equal(manifestName(target), null, JSON.stringify(target))

  const full = { version: '0.1.21', tag: 'desktop-v0.1.21', assets: ['latest.yml', 'latest-linux.yml', 'latest-mac.yml'] }
  const feed = 'https://github.com/debpalash/OpenGTM/releases/download/desktop-v0.1.21/'
  assert.deepEqual(updatePlan(full, windows), { mode: 'install', page, feed })
  assert.deepEqual(updatePlan(full, linux), { mode: 'install', page, feed })
  assert.deepEqual(updatePlan(full, { ...linux, appImage: false }), { mode: 'notify', page })
  assert.deepEqual(updatePlan(full, { platform: 'darwin', arch: 'arm64', packaged: true, appImage: false }), { mode: 'notify', page })
  assert.deepEqual(updatePlan({ ...full, assets: ['latest-linux.yml'] }, windows), { mode: 'notify', page })
  assert.deepEqual(updatePlan({ ...full, assets: ['latest.yml'] }, { ...linux, arch: 'arm64' }), { mode: 'notify', page })
})

test('the release lookup asks the GitHub API without credentials and reports refusals', async () => {
  const calls = []
  const found = await findUpdate(async (url, options) => {
    calls.push({ url, options })
    return { ok: true, json: async () => [release('desktop-v0.1.21', ['latest.yml'])] }
  }, '0.1.20')
  assert.equal(found.version, '0.1.21')
  assert.equal(calls[0].url, 'https://api.github.com/repos/debpalash/OpenGTM/releases?per_page=100')
  assert.equal(calls[0].options.credentials, 'omit')
  assert.ok(calls[0].options.signal instanceof AbortSignal)
  await assert.rejects(findUpdate(async () => ({ ok: false, status: 403 }), '0.1.20'), /HTTP 403/)
})

async function desktop(t, { releases = [release('desktop-v0.1.21', ['latest.yml'])], answers = [], target = windows, served = '0.1.21', failDownload } = {}) {
  const settings = await mkdtemp(join(tmpdir(), 'opengtm-updates-'))
  t.after(() => rm(settings, { recursive: true, force: true }))
  const log = { dialogs: [], opened: [], feeds: [], progress: [], menus: 0, downloads: 0, installs: [], order: [] }
  const updater = Object.assign(new EventEmitter(), {
    setFeedURL: options => log.feeds.push(options),
    checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: { version: served } }),
    downloadUpdate: async () => {
      log.downloads++
      if (failDownload) throw new Error('sha512 checksum mismatch\n    at stack')
      updater.emit('download-progress', { percent: 40 })
    },
    quitAndInstall: (...args) => { log.order.push('install'); log.installs.push(args) }
  })
  const updates = createUpdater({
    ...target, version: '0.1.20', settings,
    dialog: {
      showMessageBox: async (...args) => {
        const options = args.at(-1)
        log.dialogs.push(options)
        return { response: answers.length ? answers.shift() : options.cancelId ?? 0 }
      },
      showErrorBox: (title, text) => { throw new Error(title + ': ' + text) }
    },
    shell: { openExternal: async url => { log.opened.push(url) } },
    fetch: async () => {
      if (releases instanceof Error) throw releases
      return { ok: true, json: async () => releases }
    },
    loadUpdater: async () => updater, window: () => undefined,
    changed: () => { log.menus++ }, progress: value => log.progress.push(value),
    beforeInstall: () => log.order.push('before')
  })
  return { updates, updater, log, settings, label: () => updates.menuItems()[0].label }
}

test('a launch check offers a version once, stays quiet about failures and honours the opt-out', async t => {
  const { updates, log, label } = await desktop(t)
  await updates.checkOnLaunch()
  assert.equal(log.dialogs.length, 1)
  assert.equal(log.dialogs[0].message, 'OpenGTM 0.1.21 is available')
  assert.equal(label(), 'Download OpenGTM 0.1.21…')
  assert.equal(log.downloads, 0)

  const again = await desktop(t)
  await writeFile(join(again.settings, 'update-offered'), '0.1.21')
  await again.updates.checkOnLaunch()
  assert.equal(again.log.dialogs.length, 0)
  assert.equal(again.label(), 'Download OpenGTM 0.1.21…')

  const offline = await desktop(t, { releases: new Error('net::ERR_INTERNET_DISCONNECTED') })
  await offline.updates.checkOnLaunch()
  assert.equal(offline.log.dialogs.length, 0)
  assert.equal(offline.label(), 'Check for updates…')
  await offline.updates.check(true)
  assert.equal(offline.log.dialogs[0].message, 'Could not check for updates')

  const optedOut = await desktop(t)
  const [, setting] = optedOut.updates.menuItems()
  assert.equal(setting.checked, true)
  setting.click({ checked: false })
  assert.equal(optedOut.updates.menuItems()[1].checked, false)
  await optedOut.updates.checkOnLaunch()
  assert.equal(optedOut.log.dialogs.length, 0)

  const source = await desktop(t, { target: { ...windows, packaged: false } })
  await source.updates.checkOnLaunch()
  assert.equal(source.log.dialogs.length, 0)
})

test('a manual check reports the newest version and links other platforms to the release', async t => {
  const current = await desktop(t, { releases: [release('desktop-v0.1.20'), release('mobile-v0.5.0'), release('v3.0.0')] })
  await current.updates.check(true)
  assert.equal(current.log.dialogs[0].message, 'OpenGTM is up to date')

  for (const target of [{ platform: 'darwin', arch: 'arm64', packaged: true, appImage: false }, { platform: 'linux', arch: 'x64', packaged: true, appImage: false }]) {
    const { updates, log, label } = await desktop(t, { target, answers: [0], releases: [release('desktop-v0.1.21', ['latest.yml', 'latest-linux.yml', 'latest-mac.yml'])] })
    await updates.check(true)
    assert.deepEqual(log.dialogs[0].buttons, ['Open download page', 'Later'])
    assert.deepEqual(log.opened, [page])
    assert.equal(log.feeds.length, 0)
    assert.equal(label(), 'Get OpenGTM 0.1.21…')
  }
})

test('a release list with drafts, other families and a desktop release without metadata offers a link', async t => {
  // What the API returns once 0.1.21 is published as it was built, before releases carried update metadata,
  // while the next desktop release is still a draft. Anonymous requests never see drafts. A token would.
  const published = release('desktop-v0.1.21', ['OpenGTM-0.1.21-Windows-x64.exe', 'OpenGTM-0.1.21-macOS-arm64.zip', 'OpenGTM-0.1.21-Linux-x64.tar.gz', 'SHA256SUMS.txt'])
  const staged = release('desktop-v0.1.22', ['OpenGTM-0.1.22-Windows-x64.exe', 'latest.yml', 'latest-linux.yml'], { draft: true })
  const releases = [
    staged, release('mobile-v0.1.22', ['latest.yml']), release('mobile-v0.1.21'), release('v3.0.0', ['latest.yml'], { prerelease: false }),
    published, release('v2.9.0', [], { prerelease: false })
  ]
  assert.deepEqual(newestDesktopRelease(releases, '0.1.20'), { version: '0.1.21', tag: 'desktop-v0.1.21', assets: published.assets.map(asset => asset.name) })
  assert.equal(newestDesktopRelease(releases, '0.1.21'), null)
  assert.equal(newestDesktopRelease([staged, release('mobile-v9.0.0', ['latest.yml']), release('v9.0.0', ['latest.yml'])], '0.1.20'), null)

  for (const target of [windows, { platform: 'linux', arch: 'x64', packaged: true, appImage: true }]) {
    const { updates, log, label } = await desktop(t, { target, answers: [0], releases })
    await updates.check(true)
    assert.equal(log.dialogs[0].message, 'OpenGTM 0.1.21 is available')
    assert.deepEqual(log.dialogs[0].buttons, ['Open download page', 'Later'])
    assert.deepEqual(log.opened, [page])
    assert.equal(log.feeds.length, 0)
    assert.equal(log.downloads, 0)
    assert.equal(label(), 'Get OpenGTM 0.1.21…')
  }

  // Publishing the draft turns the same list into an installable update.
  const { updates, log } = await desktop(t, { releases: [{ ...staged, draft: false }, ...releases.slice(1)], served: '0.1.22' })
  await updates.check(true)
  assert.deepEqual(log.dialogs[0].buttons, ['Download update', 'View release', 'Later'])
  assert.equal(log.dialogs[0].message, 'OpenGTM 0.1.22 is available')

  const upToDate = await desktop(t, { releases: [staged, release('mobile-v9.0.0'), release('v9.0.0'), release('desktop-v0.1.20')] })
  await upToDate.updates.check(true)
  assert.equal(upToDate.log.dialogs[0].message, 'OpenGTM is up to date')
})

test('downloading and restarting each wait for the person to agree', async t => {
  const { updates, log, label } = await desktop(t, { answers: [0, 1] })
  await updates.check(true)
  assert.deepEqual(log.feeds, [{ provider: 'generic', url: 'https://github.com/debpalash/OpenGTM/releases/download/desktop-v0.1.21/', useMultipleRangeRequest: false }])
  assert.equal(log.downloads, 1)
  assert.deepEqual(log.progress, [0.4, -1])
  assert.equal(log.dialogs[1].message, 'OpenGTM 0.1.21 is ready to install')
  assert.match(log.dialogs[1].detail, /Jobs in the local engine keep running/)
  assert.deepEqual(log.installs, [])
  assert.equal(label(), 'Restart to install OpenGTM 0.1.21…')

  await updates.menuItems()[0].click()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(log.installs, [], 'Later is the default answer')
  await updates.checkOnLaunch()
  assert.equal(log.dialogs.length, 3)
})

test('agreeing to restart releases the tray before the installer starts', async t => {
  const { updates, updater, log } = await desktop(t, { answers: [0, 0] })
  await updates.check(true)
  assert.deepEqual(log.order, ['before', 'install'])
  assert.deepEqual(log.installs, [[false, true]])
  assert.equal(updater.autoDownload, false)
  assert.equal(updater.autoInstallOnAppQuit, false)
  assert.equal(updater.allowDowngrade, false)
})

test('a release whose files describe another version or fail verification is not installed', async t => {
  const mismatch = await desktop(t, { answers: [0, 0], served: '0.1.22' })
  await mismatch.updates.check(true)
  assert.equal(mismatch.log.downloads, 0)
  assert.equal(mismatch.log.dialogs[1].message, 'The update could not be downloaded')
  assert.deepEqual(mismatch.log.opened, [page])
  assert.equal(mismatch.label(), 'Download OpenGTM 0.1.21…')

  const corrupt = await desktop(t, { answers: [0, 1], failDownload: true })
  await corrupt.updates.check(true)
  assert.equal(corrupt.log.dialogs[1].detail, 'sha512 checksum mismatch')
  assert.deepEqual(corrupt.log.installs, [])
  assert.deepEqual(corrupt.log.progress, [-1])
  assert.doesNotThrow(() => corrupt.updater.emit('error', new Error('reported by electron-updater')))
})
