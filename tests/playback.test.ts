import { home } from './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { build } from 'vite'
import { chromium } from 'playwright-core'
import { openStudio, sceneSchema } from '../src/sdk.js'
import { startViewer } from '../src/server.js'
import animation from '../examples/animation.json' with { type: 'json' }
import physics from '../examples/physics.json' with { type: 'json' }

test(
  'viewer plays, pauses, seeks and stops motion and refreshes the timeline across scenes',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const dist = join(home, 'viewer')
    await build({ configFile: false, logLevel: 'error', build: { outDir: dist } })
    const { origin, server } = await startViewer({ dist })
    t.after(() => server.close())
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const tab = await browser.newPage()
    tab.setDefaultTimeout(8000)
    const errors: string[] = []
    tab.on('pageerror', (e) => errors.push(e.message))
    tab.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    await tab.goto(origin)
    const canvas = tab.locator('canvas')
    const pixels = () => canvas.evaluate((el) => (el as HTMLCanvasElement).toDataURL())
    const timeline = tab.locator('#timeline')
    const play = tab.locator('#play')
    const scrub = tab.locator('#scrub')
    const seconds = () => scrub.evaluate((el) => (el as HTMLInputElement).valueAsNumber)
    await canvas.waitFor()
    assert.equal(await timeline.isHidden(), true)

    const animated = await studio.call('replace', {
      base: 1,
      label: 'Animate vane',
      scene: sceneSchema.parse(animation),
    })
    await timeline.waitFor()
    assert.equal(await play.innerText(), 'Play')
    assert.equal(await scrub.getAttribute('type'), 'range')
    assert.equal(await scrub.getAttribute('min'), '0')
    assert.equal(await scrub.getAttribute('max'), '4')
    assert.equal(await seconds(), 0)
    const rest = await pixels()

    await play.click()
    assert.equal(await play.innerText(), 'Pause')
    await tab.waitForFunction(
      () => document.querySelector<HTMLInputElement>('#scrub')!.valueAsNumber > 0.2,
    )
    await play.click()
    assert.equal(await play.innerText(), 'Play')
    const paused = await seconds()
    assert.ok(paused > 0)
    const frame = await pixels()
    assert.ok(frame !== rest, 'playing should move the vane')
    await tab.waitForTimeout(250)
    assert.equal(await seconds(), paused)
    assert.ok((await pixels()) === frame, 'pause should hold the frame')

    await scrub.fill('2')
    assert.equal(await seconds(), 2)
    assert.match(await tab.innerText('#panels'), /3400 W/)
    const command = await tab.inputValue('#command')
    assert.match(command, /"time":2,/)
    assert.match(command, /"freeze":true/)
    const midpoint = await pixels()
    assert.ok(midpoint !== rest && midpoint !== frame, 'seeking should render the two-second pose')
    await tab.click('#stop')
    assert.equal(await seconds(), 0)
    assert.equal(await play.innerText(), 'Play')
    assert.ok((await pixels()) === rest, 'stop should restore the rest pose')

    assert.match(await tab.innerText('#panels'), /2600 W/)
    const download = tab.waitForEvent('download')
    await tab.click('#saveMotion')
    const file = await download
    assert.match(file.suggestedFilename(), /motion.glb$/)
    assert.equal(await file.failure(), null)
    assert.equal((await fetch(origin + '/api/motion/1.json')).status, 409)
    const restored = await studio.call('restore', {
      base: animated.revision,
      label: 'Static scene',
      revision: 1,
    })
    await timeline.waitFor({ state: 'hidden' })
    await studio.call('replace', {
      base: restored.revision,
      label: 'Physics only',
      scene: sceneSchema.parse(physics),
    })
    await timeline.waitFor()
    assert.equal(await play.innerText(), 'Play')
    await scrub.fill('0.5')
    await tab.waitForFunction(() => document.querySelector('#clock')?.textContent?.startsWith('0.50'))
    assert.equal(await seconds(), 0.5)
    assert.deepEqual(errors, [])

    // An incompatible viewer can get a scene summary but fail to evaluate its geometry.
    await tab.route('**/api/frame', (route) => route.fulfill({ status: 500, body: '' }), { times: 1 })
    await tab.reload()
    await tab.waitForFunction(() => document.querySelector('#error')?.textContent?.includes('HTTP 500'))
    assert.doesNotMatch(await tab.innerText('#error'), /WebGL|JSON/)
    await tab.click('#orbit')
    await canvas.waitFor()
    assert.equal(await tab.innerText('#error'), '')
  },
)
