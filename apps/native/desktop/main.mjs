import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, net, protocol, safeStorage, screen, session, shell, Tray } from 'electron'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { engineAction, localEngineSupported, setupLocalAdmin, startEngine } from './engine.mjs'
import { installRemote } from './remote-install.mjs'
import { createUpdater } from './updates.mjs'
import { nextWindowState, trackWindowState } from './window-state.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const assets = resolve(here, '../web')
const origin = 'opengtm-app://workspace'
const localWindows = new WeakSet()
let tray
let keepInTray = false
let quitting = false
let lastWindow
let cleanerWindow
let updates
const quickChatShortcut = 'CommandOrControl+Shift+Space'
const quickChatKeys = process.platform === 'darwin' ? '⌘⇧Space' : 'Ctrl+Shift+Space'
const localEngine = localEngineSupported()
const resources = app.isPackaged ? join(process.resourcesPath, 'engine') : resolve(here, '../engine/dist')
protocol.registerSchemesAsPrivileged([{ scheme: 'opengtm-app', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true
} }])

function windowForConnection(resume = false) {
  createWindow(resume === true ? '/connections?resume=1' : '/connections')
}

function createWindow(path) {
  const cleaner = path === '/clean-csv'
  const agentCli = join(resources, 'opengtm.exe')
  const stateFile = join(app.getPath('userData'), 'window-state.json')
  const { bounds, minWidth, maximized } = nextWindowState(stateFile, screen, BrowserWindow.getAllWindows(), lastWindow)
  const win = new BrowserWindow({ ...bounds, minWidth, show: cleaner || !maximized, title: 'OpenGTM',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform === 'darwin' ? {} : {
      titleBarOverlay: { color: '#00000000', symbolColor: '#999999', height: 36 }
    }),
    autoHideMenuBar: true,
    backgroundColor: '#fafafa', webPreferences: { preload: join(here, 'preload.cjs'),
      additionalArguments: [...(localEngine ? ['--opengtm-local-engine'] : []),
        ...(process.platform === 'win32' && existsSync(agentCli) ? ['--opengtm-agent-cli=' + agentCli] : [])],
      sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false }
  })
  if (process.platform !== 'darwin') win.setMenuBarVisibility(false)
  if (cleaner) {
    cleanerWindow = win
    win.on('closed', () => { cleanerWindow = undefined })
  } else {
    trackWindowState(stateFile, win, maximized)
    win.on('focus', () => { lastWindow = win })
  }
  win.on('close', event => {
    if (tray && keepInTray && !quitting && BrowserWindow.getAllWindows().length === 1) {
      event.preventDefault()
      win.hide()
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    const link = new URL(url)
    if (link.protocol === 'https:' && !link.username && !link.password) void shell.openExternal(link.href)
    if (/^mailto:[\w.+-]+@[\w.-]+\.[a-z]+\?subject=OpenGTM%20sponsorship$/i.test(link.href)) void shell.openExternal(link.href)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(origin + '/')) event.preventDefault()
  })
  win.webContents.on('did-navigate', (_event, url) => {
    if (new URL(url).pathname === '/connections') localWindows.delete(win.webContents)
  })
  void win.loadURL(origin + path)
}

function bringForward(win) {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  return win
}

function openListCleaner() {
  if (cleanerWindow) bringForward(cleanerWindow)
  else createWindow('/clean-csv')
}

function focusWorkspaceWindow() {
  const win = lastWindow && !lastWindow.isDestroyed() ? lastWindow : BrowserWindow.getAllWindows().find(item => item !== cleanerWindow)
  if (win) return bringForward(win)
}

function showWorkspace() {
  if (!focusWorkspaceWindow()) windowForConnection(true)
}

function openQuickChat() {
  const win = focusWorkspaceWindow()
  if (!win) return windowForConnection()
  if (win.webContents.getURL().startsWith(origin + '/')) win.webContents.send('opengtm:quick-chat')
}

function enableQuickChatShortcut() {
  try { return globalShortcut.register(quickChatShortcut, openQuickChat) }
  catch { return false }
}

function shortcutSetting() {
  const file = join(app.getPath('userData'), 'quick-chat-shortcut')
  const enabled = existsSync(file)
  const unavailable = enabled && !globalShortcut.isRegistered(quickChatShortcut)
  return {
    label: 'Global quick chat shortcut (' + quickChatKeys + ')' + (unavailable ? ' — unavailable' : ''),
    type: 'checkbox', checked: enabled,
    click: item => {
      try {
        if (item.checked) {
          if (!enableQuickChatShortcut()) throw Error('This shortcut is unavailable. You can still open quick chat from the Workspace or tray menu.')
          try { writeFileSync(file, '') }
          catch (error) { globalShortcut.unregister(quickChatShortcut); throw error }
        } else {
          rmSync(file, { force: true })
          globalShortcut.unregister(quickChatShortcut)
        }
      } catch (error) {
        dialog.showErrorBox('Global quick chat shortcut', error.message)
      }
      installMenu()
    }
  }
}

function traySetting() {
  return {
    label: 'Keep in taskbar tray on close', type: 'checkbox', checked: keepInTray,
    click: item => {
      const file = join(app.getPath('userData'), 'keep-in-tray')
      try {
        if (item.checked) writeFileSync(file, '')
        else rmSync(file, { force: true })
        keepInTray = item.checked
      } catch (error) {
        dialog.showErrorBox('Taskbar tray', error.message)
      }
      if (!keepInTray) showWorkspace()
      installMenu()
    }
  }
}

function installMenu() {
  const menus = [
    { label: 'Workspace', submenu: [
      { label: 'New connection window', accelerator: 'CmdOrCtrl+N', click: windowForConnection },
      { label: 'Clean CSV', accelerator: 'CmdOrCtrl+Shift+O', click: openListCleaner },
      { label: 'Quick chat', click: openQuickChat }, shortcutSetting(),
      ...(process.platform === 'win32' ? [traySetting()] : []),
      ...(localEngine ? [
        { label: 'Copy local setup token', click: async () => {
          try {
            clipboard.writeText(await engineAction('setup-token'))
            dialog.showMessageBox({ message: 'Local setup token copied.' })
          } catch { dialog.showErrorBox('Local engine', 'Start This computer first.') }
        } },
        { label: 'Stop local engine…', click: async () => {
          const answer = await dialog.showMessageBox({ message: 'Stop local jobs and services?', buttons: ['Keep running', 'Stop engine'], cancelId: 0 })
          if (answer.response === 1) {
            try { await engineAction('stop') } catch (e) { dialog.showErrorBox('Local engine', e.message) }
          }
        } }
      ] : []),
      { type: 'separator' }, ...updates.menuItems(),
      { type: 'separator' }, { role: 'quit' }
    ] }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(menus))
  tray?.setContextMenu(Menu.buildFromTemplate([
    { label: 'Quick chat', click: openQuickChat },
    { label: 'Show workspace', click: showWorkspace },
    { label: 'Clean CSV', click: openListCleaner },
    { label: 'New connection window', click: windowForConnection },
    { type: 'separator' }, shortcutSetting(), traySetting(), { role: 'quit' }
  ]))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('before-quit', () => { quitting = true })
  app.on('will-quit', () => {
    if (globalShortcut.isRegistered(quickChatShortcut)) globalShortcut.unregister(quickChatShortcut)
  })
  app.on('second-instance', () => {
    if (!app.isReady()) return
    if (keepInTray && !BrowserWindow.getAllWindows().some(win => win.isVisible())) showWorkspace()
    else windowForConnection()
  })
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    protocol.handle('opengtm-app', async request => {
      const url = new URL(request.url)
      if (url.host !== 'workspace' || request.method !== 'GET') return new Response(null, { status: 403 })
      const filename = resolve(assets, '.' + decodeURIComponent(url.pathname))
      if (filename !== assets && !filename.startsWith(assets + sep)) return new Response(null, { status: 403 })
      const file = !extname(filename) ? join(assets, 'index.html') : filename
      if (!existsSync(file)) return new Response(null, { status: 404 })
      const asset = await net.fetch(pathToFileURL(file).href)
      const headers = new Headers(asset.headers)
      headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*; frame-src 'none'; object-src 'none'; base-uri 'none'")
      if (url.pathname === '/clean-csv') {
        headers.set('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'")
      }
      return new Response(asset.body, { status: asset.status, headers })
    })
    function windowForSender(event) {
      if (event.senderFrame !== event.sender.mainFrame || !event.senderFrame.url.startsWith(origin + '/')) throw new Error('Invalid app window')
      return BrowserWindow.fromWebContents(event.sender)
    }
    const installing = new WeakSet()
    ipcMain.handle('opengtm:install-server', async (event, input) => {
      const win = windowForSender(event)
      const wc = event.sender
      if (new URL(event.senderFrame.url).pathname !== '/connections' || installing.has(wc)) throw Error('Open the server installer in a connection window.')
      installing.add(wc)
      const controller = new AbortController()
      const abort = () => controller.abort()
      wc.once('destroyed',abort)
      wc.once('did-start-navigation',abort)
      try {
        return await installRemote(input,{
          resources,signal:controller.signal,
          progress:phase=>{if(!controller.signal.aborted) wc.send('opengtm:install-progress',phase)},
          pickKey:async()=>{
            const choice = await dialog.showOpenDialog(win,{title:'Select SSH private key',properties:['openFile']})
            return choice.canceled ? null : choice.filePaths[0]
          },
          confirm:async({host,port,username,origin},fingerprint)=>{
            const hosts = join(app.getPath('userData'),'ssh-hosts')
            await mkdir(hosts,{recursive:true})
            const file = join(hosts,createHash('sha256').update(host.toLowerCase()+':'+port).digest('hex'))
            let saved
            try { saved=await readFile(file,'utf8') } catch(e){ if(e.code!=='ENOENT') throw e }
            if(saved && saved!==fingerprint){
              await dialog.showMessageBox(win,{type:'warning',message:'SSH host key changed',detail:'Verify the replacement with the server administrator before removing the saved fingerprint at '+file})
              return false
            }
            const answer = await dialog.showMessageBox(win,{type:'question',message:'Install OpenGTM on '+host+'?',
              detail:username+' @ '+host+' (port '+port+')\n'+origin+'\n\n'+(saved ? 'Saved SSH fingerprint' : 'Verify this SSH fingerprint with your server provider')+'\n'+fingerprint,
              buttons:['Cancel','Install on server'],defaultId:0,cancelId:0})
            if(answer.response!==1 || controller.signal.aborted) return false
            if(!saved){
              try { await writeFile(file,fingerprint,{flag:'wx',mode:0o600}) }
              catch(e){ if(e.code!=='EEXIST' || await readFile(file,'utf8')!==fingerprint) throw e }
            }
            return true
          }
        })
      } finally {
        installing.delete(wc)
        wc.removeListener('destroyed',abort)
        wc.removeListener('did-start-navigation',abort)
      }
    })
    // Return only OpenGTM sessions encrypted for this server and OS user.
    // The renderer caches the result so normal API requests never need IPC.
    ipcMain.on('opengtm:session', (event, operation, server, value) => {
      let result = null
      try {
        windowForSender(event)
        if (typeof server !== 'string' || new URL(server).origin !== server ||
            typeof value !== 'string' || !value || value.length > 65536 ||
            !safeStorage.isEncryptionAvailable() ||
            (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) return
        if (operation === 'protect') {
          const session = JSON.stringify({ purpose: 'opengtm-login-v1', server, token: value })
          result = safeStorage.encryptString(session).toString('base64')
        } else if (operation === 'restore') {
          const session = JSON.parse(safeStorage.decryptString(Buffer.from(value, 'base64')))
          if (session.purpose === 'opengtm-login-v1' && session.server === server && typeof session.token === 'string') {
            result = session.token
          }
        }
      } catch { /* Invalid ciphertext or unavailable OS keyring. */ }
      finally { event.returnValue = result }
    })
    ipcMain.handle('opengtm:clean-csv', event => {
      windowForSender(event)
      openListCleaner()
    })
    ipcMain.handle('opengtm:workspace-menu', event => {
      const window = windowForSender(event)
      if (window) Menu.getApplicationMenu().items[0].submenu.popup({ window })
    })
    ipcMain.handle('opengtm:caption-theme', (event, dark) => {
      const window = windowForSender(event)
      if (window && process.platform !== 'darwin') window.setTitleBarOverlay({ color: '#00000000', symbolColor: dark === true ? '#eeeeee' : '#252525' })
    })
    ipcMain.handle('opengtm:start', async event => {
      windowForSender(event)
      if (new URL(event.senderFrame.url).pathname !== '/connections') throw new Error('Open the connection picker first.')
      const endpoint = await startEngine(resources, join(process.env.LOCALAPPDATA || app.getPath('userData'), 'OpenGTM'))
      if (!event.senderFrame || new URL(event.senderFrame.url).pathname !== '/connections') throw new Error('Connection changed.')
      localWindows.add(event.sender)
      return endpoint
    })
    ipcMain.handle('opengtm:local-setup', (event, account) => {
      windowForSender(event)
      if (!localWindows.has(event.sender) || new URL(event.senderFrame.url).pathname !== '/setup') {
        throw new Error('Open This computer to set up the local engine.')
      }
      return setupLocalAdmin(account)
    })
    tray = new Tray(join(here, 'tray.png'))
    tray.setToolTip('OpenGTM')
    if (process.platform === 'win32') tray.on('click', showWorkspace)
    keepInTray = existsSync(join(app.getPath('userData'), 'keep-in-tray'))
    if (existsSync(join(app.getPath('userData'), 'quick-chat-shortcut'))) enableQuickChatShortcut()
    updates = createUpdater({
      version: app.getVersion(), packaged: app.isPackaged, platform: process.platform, arch: process.arch,
      appImage: Boolean(process.env.APPIMAGE), settings: app.getPath('userData'), dialog, shell,
      fetch: (url, options) => net.fetch(url, options),
      loadUpdater: async () => (await import('electron-updater')).default.autoUpdater,
      window: () => BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows().find(win => win.isVisible()),
      changed: installMenu,
      progress: value => { for (const win of BrowserWindow.getAllWindows()) win.setProgressBar(value) },
      // Let the last window close instead of hiding in the tray.
      beforeInstall: () => { quitting = true }
    })
    installMenu()
    windowForConnection(true)
    setTimeout(() => { updates.checkOnLaunch().catch(error => console.error(error)) }, 5000)
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) windowForConnection(true) })
    app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
  }).catch(error => { console.error(error); app.exit(1) })
}
