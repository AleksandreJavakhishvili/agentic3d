import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { openStudio, sceneSchema } from '../src/sdk.js'
import { checkVisibility, summarize, auditTicks, renderCheck } from '../src/game/visibility.js'
import orbit from '../examples/orbit-arcade.json' with { type: 'json' }

const replay = { inputs: [{ x: 0, y: 0, ticks: 12 }] }
const settings = {
  replay,
  start: 0,
  stride: 1,
  minFraction: 0.75,
  minPixels: 1,
  allowHidden: false,
  allowClipped: false,
}
test('audit includes a short final interval, limits sample work and classifies visibility independently', () => {
  assert.deepEqual(auditTicks({ ...settings, start: 3, end: 10, stride: 3 }, 320, 240, 1), [3, 6, 9, 10])
  assert.deepEqual(auditTicks({ ...settings, start: 12 }, 320, 240, 1), [12])
  assert.throws(() => auditTicks({ ...settings, start: 13 }, 320, 240, 1), /ordered/)
  assert.throws(() => auditTicks({ ...settings, start: 9, end: 8 }, 320, 240, 1), /ordered/)
  assert.throws(() => auditTicks(settings, 1920, 1920, 16), /too large/)
  const hidden = { state: 'hidden', visiblePixels: 0 } as const
  const clipped = {
    state: 'partial' as const,
    visiblePixels: 9,
    projectedPixels: 12,
    visibleFraction: 0.75,
    bounds: { x: 0, y: 1, width: 3, height: 3 },
    blockers: [{ object: 'wall', pixels: 3 }],
    clippedBy: ['left'],
  }
  const objects = { hidden, clipped }
  assert.deepEqual(checkVisibility(objects, { ...settings, minFraction: 0.8, minPixels: 10 }), {
    hidden: ['hidden'],
    clipped: ['clipped', 'fraction', 'pixels'],
  })
  assert.deepEqual(checkVisibility(objects, { ...settings, allowClipped: true, allowHidden: true }), {})
  const samples = [0, 1, 2, 3, 4, 5].map((tick) => ({
    tick,
    score: 0,
    status: 'playing',
    objects,
    failures: tick === 0 || tick === 2 ? {} : checkVisibility(objects, settings),
  }))
  const result = summarize(samples, settings)
  assert.deepEqual(result.objects.clipped.longest, { first: 3, last: 5, count: 3 })
  assert.deepEqual(result.objects.clipped.blockers, [{ object: 'wall', pixels: 12 }])
  assert.equal(result.objects.clipped.intervalCount, 2)
})

const fixture = sceneSchema.parse({
  ...orbit,
  instances: undefined,
  prefabs: undefined,
  parts: {
    pearl: { ...orbit.parts.pearl, position: [0, 0, 0] },
    screen: { shape: 'box', dimensions: [30, 30, 3], position: [50, 0, 15], material: 'blue' },
  },
  camera: { eye: [0, -0.01, 120], target: [0, 0, 0], span: 100 },
  physics: {
    backend: 'native',
    dt: 1 / 100,
    bodies: { pearl: { shape: 'sphere', type: 'dynamic' } },
    gravity: [0, 0, 0],
  },
  game: {
    mode: 'sandbox',
    player: 'pearl',
    entities: {},
    goal: 1,
    instructions: 'Stay visible',
    rules: [
      { on: { type: 'timer', ticks: 6 }, actions: [{ type: 'enable', target: 'screen', value: false }] },
      { on: { type: 'timer', ticks: 9 }, actions: [{ type: 'score', amount: 1 }] },
    ],
  },
  animation: {
    duration: 0.12,
    tracks: [
      {
        target: 'parts.screen.position',
        interpolation: 'step',
        keys: [
          { time: 0, value: [50, 0, 15] },
          { time: 0.02, value: [0, 0, 15] },
          { time: 0.04, value: [50, 0, 15] },
          { time: 0.05, value: [0, 0, 15] },
        ],
      },
    ],
  },
})
test(
  'replay audit finds transient blockers, reuses exact first failure for review and stops at victory',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: 1,
      label: 'moving screen',
      scene: fixture,
    })
    const options = {
      revision,
      replay,
      width: 360,
      height: 240,
      watch: ['pearl', 'screen'],
      changes: { name: 'Temporary camera check', parameters: {} },
      stride: 1,
      allowHidden: true,
    }
    const result = await studio.call('audit_game', options)
    const audit = result.audit!
    assert.equal(result.tick, 2)
    assert.equal(result.status, 'playing')
    assert.equal(audit.samples, 10)
    assert.equal(audit.finalTick, 9)
    assert.equal(audit.finalStatus, 'won')
    assert.deepEqual(audit.firstFailure, { tick: 2, objects: { pearl: ['occluded'] } })
    assert.deepEqual(audit.objects.pearl.longest, { first: 2, last: 3, count: 2 })
    assert.equal(audit.objects.pearl.intervalCount, 2)
    assert.equal(audit.objects.pearl.blockers[0].object, 'screen')
    assert.equal(audit.objects.screen.states.hidden, 4)
    assert.equal(audit.objects.screen.failedSamples, 0)
    assert.ok(!('changes' in audit.settings))
    const report = JSON.parse(readFileSync(result.manifest, 'utf8'))
    assert.equal(report.timeline[4].objects.pearl.state, 'visible')
    assert.equal(report.timeline[6].objects.screen.state, 'hidden')
    const still = await studio.call('observe_game', {
      revision,
      replay: { ...replay, tick: 2 },
      width: 360,
      height: 240,
      watch: options.watch,
    })
    assert.equal(still.segmentationSha256, result.segmentationSha256)
    assert.deepEqual(still.observations, result.observations)
    const pass = await studio.call('audit_game', { ...options, stride: 4 })
    assert.equal(pass.audit!.passed, true)
    assert.equal(pass.tick, 9)
    assert.deepEqual(
      JSON.parse(readFileSync(pass.manifest, 'utf8')).timeline.map((s: { tick: number }) => s.tick),
      [0, 4, 8, 9],
    )
    assert.equal((await studio.call('inspect', {})).revision, revision)
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL(result.review).href)
    await page.waitForSelector('#scan', { timeout: 4000 })
    assert.match(await page.innerText('#reading'), /screen/)
    await page.locator('#sample').fill('6')
    assert.match(await page.innerText('#reading'), /Tick 6.*passed/)
    await page.selectOption('#object', 'screen')
    assert.match(await page.innerText('#coverage'), /0 of 10/)
  },
)

test('render budgets use inclusive limits, independent peaks and the earliest joint failure', () => {
  const renderBudget = { calls: 4, triangles: 100 }
  const samples = [
    [4, 100],
    [5, 101],
    [4, 120],
    [5, 60],
  ].map(([calls, triangles], tick) => ({
    ...renderCheck({ calls, triangles }, renderBudget),
    tick,
    score: 0,
    status: 'playing',
    objects: { pearl: { state: 'hidden' as const, visiblePixels: 0 } },
    failures: tick === 1 ? { pearl: ['hidden'] } : ({} as Record<string, string[]>),
  }))
  assert.deepEqual(samples[0].exceeded, [])
  const summary = summarize(samples, { ...settings, renderBudget })
  assert.equal(summary.passed, false)
  assert.deepEqual(summary.render, {
    calls: { tick: 1, value: 5 },
    triangles: { tick: 2, value: 120 },
    failedSamples: 3,
  })
  assert.deepEqual(summary.firstFailure, {
    tick: 1,
    objects: { pearl: ['hidden'] },
    exceeded: ['calls', 'triangles'],
    renderStats: { calls: 5, triangles: 101 },
  })
  assert.throws(() => renderCheck(undefined, renderBudget), /Missing WebGL/)
  assert.deepEqual(renderCheck({ calls: 500, triangles: 10000 }, {}).exceeded, [])
})

test(
  'replay budgets isolate scene draws, preserve object IDs and expose render-only failures offline',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'budget',
      scene: sceneSchema.parse(orbit),
    })
    const options = { revision, replay, width: 480, height: 320, stride: 6 }
    await assert.rejects(studio.call('audit_game', { ...options, renderBudget: { calls: -1 } }))
    const original = await studio.call('audit_game', { ...options, renderBudget: { calls: 0 } })
    const { calls, triangles } = original.renderStats
    assert.ok(calls > 0 && triangles > 0)
    assert.equal(original.tick, 0)
    assert.equal(original.audit!.passed, false)
    assert.deepEqual(original.audit!.firstFailure, {
      tick: 0,
      objects: {},
      exceeded: ['calls'],
      renderStats: original.renderStats,
    })
    assert.equal(original.audit!.render!.failedSamples, 3)
    const still = await studio.call('observe_game', {
      revision,
      width: 480,
      height: 320,
      watch: ['pearl', 'deck', 'mid_sun'],
    })
    assert.deepEqual(still.renderStats, original.renderStats)
    const optimized = await studio.call('audit_game', {
      ...options,
      changes: { game: { ...sceneSchema.parse(orbit).game!, instancing: true } },
      renderBudget: { calls: calls - 1 },
    })
    assert.equal(optimized.audit!.passed, true)
    assert.ok(optimized.audit!.render!.calls.value < calls)
    assert.equal(optimized.audit!.render!.triangles.value, original.audit!.render!.triangles.value)
    assert.equal(optimized.tick, 12)
    assert.equal((await studio.call('inspect', {})).revision, revision)
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL(original.review).href)
    assert.equal(await page.inputValue('#object'), 'pearl')
    assert.match(await page.innerText('#budget'), /3 of 3 samples over budget/)
    assert.match(await page.innerText('#reading'), /Over budget for calls/)
    await page.locator('#sample').fill('2')
    assert.match(await page.innerText('#reading'), /Tick 12.*triangles/)
  },
)
