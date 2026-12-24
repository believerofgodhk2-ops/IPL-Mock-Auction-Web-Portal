// Desktop shell: serves the shared web bundle over app:// so routing, storage and offline play match the web app.
const { app, BrowserWindow, protocol, net, shell } = require('electron')
const { join, normalize, extname } = require('node:path'), { existsSync } = require('node:fs'), { pathToFileURL } = require('node:url')
const root = app.isPackaged ? join(process.resourcesPath, 'web') : join(__dirname, '../web/dist')
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }])
if (!app.requestSingleInstanceLock()) app.quit()
let win
const open = () => {
  win = new BrowserWindow({ width: 1360, height: 900, minWidth: 380, minHeight: 600, backgroundColor: '#0a1633', autoHideMenuBar: true, icon: join(__dirname, 'build/icon.png'), webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/.test(url)) shell.openExternal(url); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://auction/')) e.preventDefault() })
  win.loadURL('app://auction/')
}
app.whenReady().then(() => {
  protocol.handle('app', r => { const p = normalize(decodeURIComponent(new URL(r.url).pathname)).replace(/^(\.\.[/\\])+/, ''); let f = join(root, p); if (!f.startsWith(root) || !extname(p) || !existsSync(f)) f = join(root, 'index.html'); return net.fetch(pathToFileURL(f).toString()) })
  open(); app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) open() })
})
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
