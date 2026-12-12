const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('openGTMDesktop', {
  mac: process.platform === 'darwin',
  windows: process.platform === 'win32',
  agentCliPath: process.argv.find(arg => arg.startsWith('--opengtm-agent-cli='))?.slice('--opengtm-agent-cli='.length),
  protectSession: (server, token) => ipcRenderer.sendSync('opengtm:session', 'protect', server, token),
  restoreSession: (server, ciphertext) => ipcRenderer.sendSync('opengtm:session', 'restore', server, ciphertext),
  openWorkspaceMenu: () => ipcRenderer.invoke('opengtm:workspace-menu'),
  openListCleaner: () => ipcRenderer.invoke('opengtm:clean-csv'),
  onQuickChat: callback => {
    const listener = () => callback()
    ipcRenderer.on('opengtm:quick-chat', listener)
    return () => ipcRenderer.removeListener('opengtm:quick-chat', listener)
  },
  setCaptionTheme: dark => ipcRenderer.invoke('opengtm:caption-theme', dark === true),
  localEngine: process.argv.includes('--opengtm-local-engine'),
  installServer: options => ipcRenderer.invoke('opengtm:install-server',options),
  onInstallProgress: callback => {
    const listener = (_event, phase) => callback(phase)
    ipcRenderer.on('opengtm:install-progress',listener)
    return () => ipcRenderer.removeListener('opengtm:install-progress',listener)
  },
  startEngine: () => ipcRenderer.invoke('opengtm:start'),
  setupLocalAdmin: account => ipcRenderer.invoke('opengtm:local-setup', account)
})
