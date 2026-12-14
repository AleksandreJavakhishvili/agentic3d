import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { createHoverEpisode, openStudio, createDroneSession, droneSchema } from '../src/sdk.js'
import { wasmFile } from '../src/portable/files.js'

const skip = !process.env.TEST_CORE
test('legacy recordings retain classic dynamics, enhanced GPS holds, episodes reset', { skip }, () => {
  assert.equal(droneSchema.parse({ config: {} }).config.physics.model, 'classic')
  const bytes = readFileSync(wasmFile)
  const { config } = droneSchema.parse({ config: { physics: { noiseScale: 0, gpsTicks: 12 } } })
  assert.equal(config.physics.model, 'enhanced')
  const session = createDroneSession(bytes, config)
  const gps = () => session.state.slice(24, 27)
  const first = gps()
  for (let i = 0; i < 11; i++) session.step([0, 0, 1, 0])
  assert.deepEqual(gps(), first)
  session.step([0, 0, 1, 0])
  assert.notDeepEqual(gps(), first)
  assert.ok(session.state[32] > 0 && session.state[33] > 0)
  const episode = createHoverEpisode(bytes, config, 1)
  const start = episode.reset()
  const step = () => episode.step([0, 0, 0, 0])
  for (let i = 1; i <= 10; i++) {
    const result = step()
    assert.equal(result.tick, 12 * i)
    assert.equal(result.truncated, i === 10)
    assert.ok(result.reward > 0.99)
  }
  assert.throws(step, /Reset/)
  assert.deepEqual(episode.reset(), start)
})
test('synchronized fleet resolves pair contacts deterministically', { skip }, async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const replay = () =>
    studio.call('drone_fleet', {
      vehicles: [
        { id: 'A', start: [-1, 0, 2], inputs: [{ ticks: 120, right: 1 }] },
        { id: 'B', start: [1, 0, 2], inputs: [{ ticks: 120, right: -1 }] },
      ],
      stride: 12,
    })
  const result = await replay()
  assert.deepEqual(result, await replay())
  assert.equal(result.samples.length, 22)
  assert.ok(result.pairs[0].contacts > 0)
  assert.equal(result.pairs[0].closest, 0.5)
})
test(
  'offline motion lab switches solvers and pauses',
  { skip: skip || !process.env.TEST_CHROME },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { html } = await studio.call('package_motion_lab', {})
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(pathToFileURL(html).href)
    for (const [id, label] of [
      ['cloth', '120 Hz'],
      ['water', '60 Hz'],
      ['air', 'GPU tracers'],
    ]) {
      await page.click('#' + id)
      await page.waitForFunction(
        (label) => document.querySelector('#data')?.textContent?.includes(label),
        label,
        { timeout: 5000 },
      )
      await page.click('#restart')
    }
    await page.click('#pause')
    assert.equal(await page.textContent('#pause'), 'Resume')
    assert.deepEqual(errors, [])
  },
)
