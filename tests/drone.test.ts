import './isolated.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { openStudio, droneSchema, createDroneSession } from '../src/sdk.js'
import { wasmFile } from '../src/portable/files.js'
import example from '../examples/drone.json' with { type: 'json' }

const skip = !process.env.TEST_CORE
const flight = droneSchema.parse(example)

test('flight plans validate and version independently of other scene data', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const before = await studio.call('inspect', {})
  const saved = await studio.call('edit', {
    base: before.revision,
    label: 'Practice',
    changes: { drone: flight },
  })
  assert.deepEqual(saved.scene.drone, flight)
  const cleared = await studio.call('edit', {
    base: saved.revision,
    label: 'Clear',
    changes: { drone: null },
  })
  assert.deepEqual(cleared.scene, before.scene)
  for (const bad of [
    { config: { start: [-3, 9, 2] } },
    { inputs: [{ ticks: 2, right: 2 }] },
    { inputs: [{ ticks: 72000 }, { ticks: 1 }] },
  ])
    assert.throws(() => droneSchema.parse(bad))
  if (!skip) {
    const pinned = await studio.call('drone_simulate', { revision: saved.revision })
    assert.equal(pinned.summary.ticks, 1335)
    assert.equal(pinned.summary.contacts, 0)
  }
})

test(
  'native, WASM batch, and interactive physics agree on a gusty recorded flight',
  { skip },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const before = await studio.call('history', {})
    const config = { ...flight.config, gust: 1.25 }
    const options = { config, inputs: flight.inputs, stride: 71 }
    const a = await studio.call('drone_simulate', options)
    const b = await studio.call('drone_simulate', { ...options, engine: 'wasm' })
    assert.deepEqual(a.samples, b.samples)
    assert.deepEqual(a.summary, b.summary)
    assert.equal(b.samples.at(-1)?.tick, 1335)
    const session = createDroneSession(readFileSync(wasmFile), config)
    for (const u of flight.inputs)
      for (let i = 0; i < u.ticks; i++) session.step([u.right, u.forward, u.climb, u.yaw])
    assert.deepEqual(Array.from(session.state.slice(0, 3)), a.summary.finalPosition)
    assert.deepEqual(Array.from(session.state.slice(24, 27)), b.samples.at(-1)?.gps)
    session.reset()
    assert.deepEqual(Array.from(session.state.slice(0, 3)), config.start)
    assert.throws(() => session.step([0, 0, 2, 0]))
    assert.deepEqual(await studio.call('history', {}), before)
  },
)

test('parallel sweep preserves order, hover, contacts and energy depletion', { skip }, async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const cases = Array.from({ length: 100 }, (_, i) => ({
    seed: i,
    wind: [i / 100, 0, 0] as [number, number, number],
  }))
  const { results } = await studio.call('drone_sweep', { cases })
  assert.deepEqual(
    results.map((r) => r.weather.seed),
    cases.map((r) => r.seed),
  )
  assert.deepEqual(results[0].finalPosition, [0, 0, 2])
  assert.ok(results[0].energyWh > 0)
  assert.ok(results[99].finalPosition[0] > 5)
  const collision = await studio.call('drone_simulate', {
    config: { boxes: [[0, 3, 2, 5, 1, 5]] },
    inputs: [{ ticks: 480, forward: 1 }],
  })
  assert.ok(collision.summary.contacts >= 1)
  assert.ok(collision.summary.finalPosition[1] <= 2.251)
  const drained = await studio.call('drone_simulate', { config: { batteryWh: 0.001 } })
  assert.equal(drained.samples.at(-1)?.remainingWh, 0)
  assert.equal(drained.summary.finalPosition[2], 0.25)
})

test(
  'offline pilot can switch cameras, replay and export a headless-compatible recording',
  { skip: skip || !process.env.TEST_CHROME },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const flight = { inputs: [{ ticks: 64, climb: 1 }] }
    const { html } = await studio.call('package_drone', flight)
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(15000)
    await page.goto(pathToFileURL(html).href)
    await page.click('#fpv')
    assert.equal(await page.getAttribute('#fpv', 'aria-pressed'), 'true')
    await page.click('#telemetry')
    assert.ok(await page.locator('#adapter').innerText())
    await page.click('#replay')
    await page.waitForFunction(() => document.querySelector('#tick')?.textContent === '64')
    const simulated = await studio.call('drone_simulate', flight)
    assert.equal(await page.textContent('#altitude'), simulated.summary.finalPosition[2].toFixed(1))
    await page.click('#record')
    await page.keyboard.down('w')
    await page.waitForFunction(() => Number(document.querySelector('#duration')?.textContent) > 30)
    await page.keyboard.up('w')
    await page.click('#record')
    const downloaded = page.waitForEvent('download')
    await page.click('#download')
    const saved = droneSchema.parse(JSON.parse(readFileSync(await (await downloaded).path(), 'utf8')))
    const result = await studio.call('drone_simulate', saved)
    assert.ok(result.summary.finalPosition[1] > 0)
    const weather = await studio.call('drone_sweep', { cases: [{}, { wind: [1, 0, 0] }], report: true })
    await page.goto(pathToFileURL(weather.html!).href)
    await page.selectOption('#metric', 'energyWh')
    assert.equal(await page.locator('svg circle').count(), 2)
    assert.equal(await page.locator('tbody tr').count(), 2)
    assert.deepEqual(errors, [])
  },
)
