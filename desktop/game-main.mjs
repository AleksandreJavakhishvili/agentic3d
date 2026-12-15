import { app, BrowserWindow, ipcMain, session } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openGame } from './server.mjs'

app
  .whenReady()
  .then(async () => {
    const root = import.meta.dirname
    const page = pathToFileURL(join(root, 'index.html')).href
    const frame = JSON.parse(await readFile(join(root, 'frame.json'), 'utf8'))
    const local = session.fromPartition('game')
    local.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
    local.setPermissionCheckHandler(() => false)
    local.webRequest.onBeforeRequest((details, reply) =>
      reply({ cancel: details.url !== page && !details.url.startsWith('blob:') }),
    )
    const win = new BrowserWindow({
      width: 1200,
      height: 800,
      webPreferences: {
        session: local,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: join(root, 'game-preload.cjs'),
      },
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    function check(event) {
      if (
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame ||
        event.senderFrame.url !== page
      )
        throw Error('Unexpected game request')
    }
    let game,
      starting = false
    function free() {
      game?.free()
      game = undefined
    }
    ipcMain.handle('game:start', async (event) => {
      check(event)
      if (starting) throw Error('Already starting')
      starting = true
      try {
        free()
        game = await openGame(frame)
        return game.dt
      } finally {
        starting = false
      }
    })
    ipcMain.on('game:tick', (event, command, input) => {
      try {
        check(event)
        if (!game) throw Error('Game unavailable')
        let value
        switch (command) {
          case 'step':
            value = game.step(input)
            break
          case 'snapshot':
            value = game.snapshot()
            break
          case 'free':
            free()
            break
          default:
            throw Error('Invalid operation')
        }
        event.returnValue = { value }
      } catch (error) {
        event.returnValue = { error: error.message }
      }
    })
    win.on('closed', () => {
      free()
      app.quit()
    })
    await win.loadURL(page)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
