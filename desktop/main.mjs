import { app, BrowserWindow, dialog, session } from 'electron'
import { join, resolve } from 'node:path'
import project from './project.json' with { type: 'json' }

app.enableSandbox()
if (process.platform === 'win32') app.setAppUserModelId('studio.agentic3d.viewer')
process.env.AGENTIC3D_HOME = resolve(
  process.env.AGENTIC3D_HOME || process.env.EXPLORATIUM_HOME || project.home,
)

let viewer
let window
app.on('window-all-closed', () => app.quit())
app.on('before-quit', () => {
  viewer?.server.close()
  viewer?.server.closeAllConnections()
})

async function launch() {
  await app.whenReady()
  const { startViewer } = await import('./server.mjs')
  viewer = await startViewer({ dist: join(app.getAppPath(), 'dist') })
  const { origin } = viewer
  const isolated = session.fromPartition('viewer')
  isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  isolated.setPermissionCheckHandler(() => false)
  isolated.webRequest.onBeforeRequest(({ url }, respond) => {
    const allowed =
      url.startsWith(origin + '/') || url.startsWith('blob:' + origin + '/') || url.startsWith('data:')
    respond({ cancel: !allowed })
  })
  window = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 740,
    minHeight: 540,
    show: false,
    webPreferences: {
      session: isolated,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
    },
  })
  if (process.platform !== 'darwin') window.removeMenu()
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.once('ready-to-show', () => window.show())
  await window.loadURL(origin + '/')
}

launch().catch((error) => {
  dialog.showErrorBox('Cannot open Agentic3D', process.env.AGENTIC3D_HOME + '\n' + error.message)
  app.quit()
})
