import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  auditGlbSupportRates,
  auditGlbSupport,
  openStudio,
  evaluate,
  glb,
  optimizeMotion,
} from '../src/sdk.js'
import { rigidWasmFile } from '../src/portable/files.js'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const read = (name: string) => readFileSync(new URL('../benchmarks/feeder/' + name, import.meta.url))
const scene = evaluate(JSON.parse(read('source.json').toString())).scene
const model = {
  objects: ['frontLeft', 'frontRight', 'backLeft', 'backRight'],
  planeZ: 0,
  loads: [{ object: 'carriage', kg: 1 }],
  inertial: { gravityMmS2: [0, 0, -9810] as [number, number, number] },
  minMargin: 15,
}
test('a sweep reuses identical rounded grids and matches standalone checks in native and WASM', async () => {
  const bytes = await glb(evaluate(scene), { motion: { fps: 72, duration: 0.25 }, shot: false })
  const args = { ...model, rates: { fromHz: 24, toHz: 32 }, summaryOnly: false }
  const result = await auditGlbSupportRates(bytes, args)
  assert.deepEqual(await auditGlbSupportRates(bytes, args, wasm), result)
  assert.equal(result.observations.length, 9)
  assert.equal(result.summary.uniqueGrids, 3)
  assert.equal(result.summary.checkedSamples, 5 + 6 + 7)
  for (const row of result.observations) {
    const single = await auditGlbSupport(bytes, { ...model, hz: row.requestedHz })
    assert.equal(row.hz, single.hz)
    assert.equal(row.sampleCount, single.sampleCount)
    assert.equal(
      row.minimumMarginMm,
      single.timeline.find((r) => r.sample === single.lowestMarginSample)?.marginMm ?? null,
    )
    assert.equal(row.passed, single.passed)
    assert.equal(row.firstFailure, single.firstFailure)
    assert.equal(row.failures, single.failures)
  }
  for (const rates of [
    [],
    [24, 24],
    { fromHz: 32, toHz: 24 },
    { fromHz: 24.5, toHz: 32 },
    { fromHz: 0, toHz: 32 },
    { fromHz: 1, toHz: 8 },
  ]) {
    await assert.rejects(auditGlbSupportRates(bytes, { ...model, rates }))
  }
})
test('check all rates before committing a motion edit and retain both failure witnesses', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Feeder',
    scene,
  })
  const args = {
    base,
    label: 'Reduce second stroke',
    preview: false,
    object: 'carriage',
    axis: 'x' as const,
    controls: ['parts.carriage.position'],
    reference: { start: 0, end: 1 },
    window: { start: 1, end: 2 },
    ratio: 0.8,
    retryWithoutFade: true,
    smooth: true,
    motion: { fps: 72 },
    maxAttempts: 3,
    solve: [
      {
        parts: ['pivot', 'beam', 'hinge', 'rod', 'slider'] as [string, string, string, string, string],
        bend: [0, 0, 1] as [number, number, number],
      },
    ],
    compare: { checks: [{ objects: ['carriage'], start: 1, gain: 0.8 }] },
    geometry: { loop: Object.keys(scene.parts!), toleranceMm: 0.5 },
    summaryOnly: true,
  }
  const preview = await studio.call('fit_excursion', {
    ...args,
    preview: true,
    support: { ...model, rates: [24, 48, 72] },
  })
  assert(preview.passed)
  const support = { ...model, rates: { fromHz: 24, toHz: 239 } }
  const miss = await studio.call('fit_excursion', { ...args, support })
  assert(!miss.committed && !miss.passed)
  assert.equal(miss.summary.reason, 'support')
  assert.equal(miss.summary.sweep?.failedGrids, 147)
  assert.equal(miss.summary.sweep?.firstFailure?.requestedHz, 179)
  assert.deepEqual(miss.summary.sweep?.firstFailure?.reasons, ['margin'])
  assert.equal(miss.summary.sweep?.worstMargin?.requestedHz, 239)
  assert.equal((await studio.call('inspect', {})).revision, base)
  await assert.rejects(
    studio.call('fit_excursion', { ...args, support, maxBakeFps: 95 }),
    /higher source-rate multiple/,
  )
  const exhausted = await studio.call('fit_excursion', {
    ...args,
    support: { ...model, rates: [239] },
    maxBakeFps: 192,
    maxAttempts: 4,
    summaryOnly: false,
  })
  assert(!exhausted.committed && !exhausted.passed)
  assert.deepEqual(
    exhausted.trials.map((t) => t.fps),
    [72, 72, 72, 96],
  )
  assert.equal((await studio.call('inspect', {})).revision, base)
  const saved = await studio.call('fit_excursion', { ...args, support, maxBakeFps: 192, maxAttempts: 8 })
  assert.equal(saved.options.motion.fps, saved.summary.fps)
  assert.equal(saved.summary.timeScale, undefined)
  assert(saved.committed && saved.passed)
  const checked = await studio.call('audit_support_rates', {
    revision: saved.revision,
    motion: saved.options.motion,
    shot: false,
    ...support,
  })
  assert.equal(checked.sha256, saved.sha256)
  assert.equal(checked.summary.uniqueGrids, 216)
  assert.equal(checked.summary.failedGrids, 0)
  assert.deepEqual(checked.summary, saved.summary.sweep)
  assert.deepEqual(checked.observations, [])
  const current = await studio.call('inspect', {})
  const selected = await optimizeMotion(evaluate(current.scene), {
    candidates: [saved.options.motion.fps!],
    support: { ...support, rates: { fromHz: 235, toHz: 239 } },
  })
  assert.equal(selected.selected?.sha256, saved.sha256)
  const attempt = selected.results[0]
  assert('supportSweep' in attempt && attempt.supportSweep?.uniqueGrids === 5)
})
