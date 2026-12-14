import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { _electron } from 'playwright-core'

const { platform, arch } = process
const binary = {
  darwin: 'Agentic3D.app/Contents/MacOS/Agentic3D',
  win32: 'Agentic3D.exe',
  linux: 'Agentic3D',
}[platform]
if (!binary) throw Error(`Unsupported desktop platform: ${platform}`)
const executablePath = resolve(
  import.meta.dirname,
  '../release',
  `Agentic3D-${platform}-${arch}`,
  binary,
)
// A missing database opens a blocking native error dialog before the first window.
const home = process.env.AGENTIC3D_HOME || process.env.EXPLORATIUM_HOME
if (home && !existsSync(resolve(home, 'studio.sqlite')))
  throw Error('Initialize the desktop test workspace with npm run -s x inspect before launching.')
const app = await _electron.launch({ executablePath, chromiumSandbox: true, timeout: 15000 })
let origin
try {
  const page = await app.firstWindow({ timeout: 10000 })
  page.setDefaultTimeout(12000)
  page.on('pageerror', console.error)
  await page.locator('#orbit:enabled').waitFor()
  origin = new URL(page.url()).origin
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const state = await (await fetch(origin + '/api/state')).json()
  assert.equal(await page.locator('#title').textContent(), state.scene.name)
  assert.equal((await fetch(origin + '/api/state', { method: 'POST' })).status, 403)
  assert.equal((await fetch(origin + '/.local/studio.sqlite')).status, 404)
  if (state.shots.length)
    await page.waitForFunction(() => document.querySelector('#photo').naturalWidth > 0)
  await page.locator('#orbit').click()
  await page.waitForFunction(
    () => document.querySelector('#canvas canvas') || document.querySelector('#error')?.textContent,
  )
  assert.equal(await page.locator('#error').textContent(), '')
  await page.locator('#canvas canvas').waitFor()
  await page.click('#inspect')
  await page.click('#history summary')
  const { entries } = await (await fetch(origin + '/api/history')).json()
  assert.equal(entries[0].revision, state.revision)
  await page.waitForFunction(() =>
    document.querySelector('#historyStatus').textContent.match(/of \d+ change|No earlier|No field/),
  )
  if (entries.length > 1)
    assert.equal(await page.inputValue('#historyBase'), String(entries[1].revision))
  await page.click('#inspect')
  await page.click('#fit')
  await page.click('#reset')
  const gpu = await app.evaluate(({ app, BrowserWindow }) => {
    const prefs = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences()
    return {
      packaged: app.isPackaged,
      sandbox: prefs.sandbox,
      contextIsolation: prefs.contextIsolation,
      nodeIntegration: prefs.nodeIntegration,
      webgl: app.getGPUFeatureStatus().webgl,
    }
  })
  const renderer = await page.evaluate(() => {
    const gl = document.querySelector('#canvas canvas').getContext('webgl2')
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)
  })
  console.log({
    origin,
    revision: state.revision,
    scene: state.scene.name,
    shots: state.shots.length,
    gpu,
    renderer,
  })
  assert.deepEqual(gpu, {
    packaged: true,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webgl: 'enabled',
  })
  assert.doesNotMatch(
    renderer,
    /swiftshader|software|llvmpipe|softpipe|Microsoft Basic Render Driver|WARP/i,
  )
  assert.equal(await page.evaluate(() => typeof process), 'undefined')
  assert.equal(await page.locator('#error').textContent(), '')
} finally {
  await app.close()
}
await assert.rejects(fetch(origin + '/api/state'))
