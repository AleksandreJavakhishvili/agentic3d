import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openStudio } from '../src/sdk.js'
import carriage from '../examples/carriage.json' with { type: 'json' }
import orchard from '../examples/orchard.json' with { type: 'json' }

async function load(t: { after: (fn: () => void) => void }, scene: unknown) {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Balance',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  return { studio, revision }
}
const args = {
  objects: ['left', 'right'],
  loads: [
    { object: 'base', kg: 2 },
    { object: 'payload', kg: 3 },
  ],
  planeZ: 0,
  minMargin: 2,
  times: [0, 1, 2, 3, 4],
}
test('a moving child crosses a support edge between passing endpoints', async (t) => {
  const { studio, revision } = await load(t, carriage)
  const report = await studio.call('audit_support', args)
  assert.equal(report.totalKg, 5)
  assert.equal(report.firstFailure, 2)
  assert.equal(report.lowestMarginSample, 2)
  assert.equal(report.failures, 1)
  assert.deepEqual(report.timeline[2].failures, ['margin'])
  assert.equal(report.timeline[2].marginMm, -6)
  const [x, y, z] = report.timeline[2].centerMm
  assert.deepEqual([x, y], [18, 0])
  assert.ok(Math.abs(z - 14.3) < 1e-10)
  const compact = await studio.call('audit_support', { ...args, summaryOnly: true })
  assert.equal(compact.sampleCount, 5)
  assert.deepEqual(compact.timeline, [report.timeline[2]])
  const wide = await studio.call('audit_support', {
    ...args,
    changes: { parts: { right: { position: [19, 0, 2.5] } } },
  })
  assert.equal(wide.passed, true)
  assert.equal(wide.timeline[2].marginMm, 3)
  assert.equal((await studio.call('inspect', {})).revision, revision)
})
test('load offsets rotate in local millimetres and partial contact never hides penetration', async (t) => {
  const { studio } = await load(t, carriage)
  const options = {
    ...args,
    times: [0],
    loads: [{ object: 'near', kg: 1, centerMm: [0, 0, 8] as [number, number, number] }],
  }
  const r = await studio.call('audit_support', options)
  assert.ok(Math.abs(r.timeline[0].centerMm[0] - 8) < 1e-10)
  const bad = await studio.call('audit_support', {
    ...options,
    minContacts: 1,
    changes: { parts: { right: { position: [10, 0, 2] }, left: { position: [-10, 0, 3] } } },
  })
  assert.equal(bad.firstFailure, 0)
  assert.equal(bad.lowestMarginSample, null)
  assert.deepEqual(bad.timeline[0].failures, ['penetration', 'contacts', 'noArea'])
  await assert.rejects(studio.call('audit_support', { ...args, loads: [{ object: 'base' }] }), /kg/)
  await assert.rejects(
    studio.call('audit_support', { ...args, loads: [args.loads[0], args.loads[0]] }),
    /Duplicate/,
  )
  await assert.rejects(studio.call('audit_support', { ...args, times: [1, 1] }), /increasing/)
})
for (const backend of ['native', 'rapier'] as const)
  test(backend + ' mass follows motion and recorded gameplay', async (t) => {
    const { studio } = await load(t, { ...orchard, physics: { ...orchard.physics, backend } })
    const options = { objects: ['deck'], planeZ: -2, loads: [{ object: 'moon' }] }
    const rest = await studio.call('audit_support', { ...options, times: [0, 0.1] })
    assert.equal(rest.totalKg, 1)
    assert.equal(rest.passed, true)
    const recorded = await studio.call('audit_support', {
      ...options,
      replay: { inputs: [{ x: 0, y: 1, ticks: 60 }], ticks: [0, 60] },
    })
    assert.equal(recorded.axis, 'tick')
    assert.deepEqual(recorded.timeline[0].centerMm, rest.timeline[0].centerMm)
    assert.ok(recorded.timeline[1].centerMm[1] > rest.timeline[0].centerMm[1])
  })
test(
  'offline support review preserves every sample in compact mode',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const { chromium } = await import('playwright-core')
    const { pathToFileURL } = await import('node:url')
    const { studio } = await load(t, carriage)
    const report = await studio.call('audit_support', {
      ...args,
      times: Array.from({ length: 121 }, (_, i) => i / 30),
      summaryOnly: true,
      review: true,
    })
    assert.equal(report.lowestMarginSample, 2)
    assert.equal(report.timeline.length, 2)
    const browser = await chromium.launch({ channel: 'chrome' })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 840 } })
    await page.goto(pathToFileURL(report.review!).href)
    assert.equal(await page.locator('#status').innerText(), 'Passed')
    await page.locator('#first').click()
    assert.equal(await page.locator('#status').innerText(), 'Failed')
    assert.ok(
      (await page.locator('#time').innerText()).startsWith(String(report.firstFailure) + ' seconds'),
    )
    await page.locator('#worst').click()
    assert.match(await page.locator('#margin').innerText(), /-6.000 mm/)
    await page.getByRole('slider').press('End')
    assert.equal(await page.locator('#status').innerText(), 'Passed')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  },
)
