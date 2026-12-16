import './isolated.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  evaluate,
  openStudio,
  fitExcursion,
  fitExcursionGlb,
  compareGlbMotion,
  glb,
} from '../src/sdk.js'
import { rigidWasmFile } from '../src/portable/files.js'
import animation from '../examples/animation.json' with { type: 'json' }
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const box = { shape: 'box', material: 'copper', dimensions: [1, 1, 1], position: [0, 0, 0] }
const scene = evaluate({
  ...animation,
  parts: { slide: box, marker: { ...box, parent: 'slide', position: [1, 0, 0] }, fixed: box },
  animation: {
    duration: 2,
    loop: true,
    tracks: [
      {
        target: 'parts.slide.position',
        interpolation: 'linear',
        keys: [0, 10, 0, 10, 0].map((z, i) => ({ time: i / 2, value: [0, 0, z] })),
      },
    ],
  },
}).scene
const input = {
  object: 'marker',
  controls: ['parts.slide.position'],
  reference: { start: 0, end: 1 },
  window: { start: 1, end: 2 },
  ratio: 0.5,
  tolerance: 1e-4,
  motion: { fps: 4 },
  geometry: { loop: ['marker'], planted: ['fixed'] },
}
test('world travel fit agrees across native and WASM and changes only interior keys', async () => {
  const original = structuredClone(scene)
  const result = await fitExcursion(scene, input)
  assert.deepEqual(result, await fitExcursion(scene, input, wasm))
  assert.deepEqual(scene, original)
  assert.ok(result.passed)
  assert.deepEqual(
    result.trials.map((t) => t.gain),
    [1, 0.5],
  )
  assert.ok(Math.abs(result.trials[1].travelMm! - 5) < 1e-5)
  original.animation!.tracks[0].keys[3].value = [0, 0, 5]
  assert.deepEqual(result.changes?.animation, original.animation)
})
test('reject ambiguous or stationary targets and bound the search', async () => {
  await assert.rejects(fitExcursion(scene, { ...input, reference: { start: 0, end: 1.5 } }), /disjoint/)
  await assert.rejects(fitExcursion(scene, { ...input, object: 'fixed' }), /too small/)
  await assert.rejects(fitExcursion(scene, { ...input, window: { start: 1.1, end: 2 } }), /anchors/)
  await assert.rejects(
    fitExcursion(scene, { ...input, controls: ['parts.fixed.position'] }),
    /continuous/,
  )
  assert.equal((await fitExcursion(scene, { ...input, maxAttempts: 1 })).changes, null)
})
test('only commit passing edits and reproduce preview bytes', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Slide',
    scene,
  })
  const args = { ...input, base, label: 'Adjust' }
  const preview = await studio.call('fit_excursion', args)
  assert.ok(preview.passed && !preview.committed)
  for (const extra of [
    { geometry: { planted: ['marker'] } },
    { visibility: { subjects: ['marker'], minPixels: 90000 } },
  ]) {
    const miss = await studio.call('fit_excursion', {
      ...args,
      ...extra,
      preview: false,
      maxAttempts: 2,
    })
    assert.ok(!miss.passed && !miss.committed)
  }
  assert.equal(
    (await studio.call('fit_excursion', { ...args, preview: false, ratio: 1 })).committed,
    false,
  )
  assert.equal((await studio.call('inspect', {})).revision, base)
  const saved = await studio.call('fit_excursion', { ...args, preview: false })
  assert.ok(saved.committed)
  const playback = await studio.call('audit_motion', {
    revision: saved.revision,
    motion: input.motion,
    shot: false,
    ...input.geometry,
  })
  assert.equal(playback.sha256, preview.sha256)
})

test('comparison blocks the wrong gain and verifies a saved revision against its source', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Slide',
    scene,
  })
  const args = { ...input, base, label: 'Shorter stroke', preview: false, maxAttempts: 2 }
  const checks = [
    { objects: ['marker', 'slide'], end: 1 },
    { objects: ['marker'], start: 1, gain: 0.5 },
  ]
  const miss = await studio.call('fit_excursion', {
    ...args,
    compare: { checks: [{ objects: ['marker'] }] },
  })
  assert(!miss.committed && !miss.passed)
  const trial = miss.trials.at(-1)!
  assert.equal(trial.reason, 'comparison')
  const failure = trial.comparison!.results[0]
  assert.equal(failure.worstTime, 1.5)
  assert(Math.abs(failure.maxErrorMm - 5) < 1e-5)
  assert.equal((await studio.call('inspect', {})).revision, base)
  const fit = await studio.call('fit_excursion', { ...args, compare: { checks } })
  assert(fit.committed)
  const comparison = await studio.call('compare_motion', {
    referenceRevision: base,
    revision: fit.revision,
    referenceMotion: input.motion,
    motion: input.motion,
    checks,
  })
  assert(comparison.passed)
  assert.equal(comparison.sha256, fit.sha256)
  assert.deepEqual(fit.trials.at(-1)?.comparison?.results, comparison.results)
})
test('reference keys, extra delivery keys and transformed object axes are distinguishable', async () => {
  const clip = (s: typeof scene, fps: number) => glb(evaluate(s), { shot: false, motion: { fps } })
  const original = await clip(scene, 2)
  const variant = structuredClone(scene)
  variant.animation!.tracks.push({
    target: 'parts.slide.rotation',
    keys: [0, 45, 0, 0].map((v, i) => ({
      time: [0, 0.25, 0.5, 2][i],
      value: [0, 0, v] as [number, number, number],
    })),
  })
  const revised = await clip(variant, 4)
  const checks = [
    { objects: ['slide'], mode: 'basis' as const },
    { objects: ['slide', 'marker'], mode: 'center' as const },
  ]
  assert((await compareGlbMotion(original, revised, { checks })).passed)
  const result = await compareGlbMotion(original, revised, { checks, grid: 'both' })
  assert.deepEqual(await compareGlbMotion(original, revised, { checks, grid: 'both' }, wasm), result)
  assert.deepEqual(
    result.results.map((r) => r.failures),
    [1, 0, 1],
  )
  assert.equal(result.results[0].firstFailure, 0.25)
  assert(!(await compareGlbMotion(original, revised, { checks, substeps: 2 })).passed)
  await assert.rejects(
    compareGlbMotion(original, revised, { checks: [{ objects: ['slide'], start: 2, end: 1 }] }),
    /reversed/,
  )
  await assert.rejects(
    compareGlbMotion(original, revised, { checks: [{ objects: ['slide'], mode: 'basis', gain: 2 }] }),
    /ignores translation/,
  )
})
test('deliver only bytes verified against the supplied reference file', async () => {
  const referenceGlb = await glb(evaluate(scene), { shot: false, motion: { fps: 2 } })
  const compare = { checks: [{ objects: ['slide'], start: 1, gain: 0.5 }] }
  const options = { ...input, compare, referenceGlb, maxAttempts: 2 }
  const fit = await fitExcursionGlb(scene, options)
  assert(fit.bytes && fit.audit?.passed)
  assert.deepEqual(await fitExcursionGlb(scene, options, wasm), fit)
  assert.deepEqual(fit.bytes, await glb(evaluate({ ...scene, ...fit.changes }), fit.options))
  const report = fit.trials.at(-1)!.comparison!
  assert.equal(report.sampleCount, 5)
  assert.equal(report.sha256, fit.audit.sha256)
  assert.deepEqual(report, await compareGlbMotion(referenceGlb, fit.bytes, compare))
  const rejected = await fitExcursionGlb(scene, { ...options, referenceGlb: fit.bytes })
  assert.equal(rejected.trials.at(-1)?.reason, 'comparison')
  assert(!rejected.passed && !rejected.changes && !rejected.bytes && !rejected.audit)
  await assert.rejects(fitExcursionGlb(scene, { ...input, referenceGlb }), /compare checks/)
  assert(!('bytes' in (await fitExcursion(scene, input))))
})

test('compact command reports retain evidence and select the closest failed fit', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Motion',
    scene,
  })
  const args = { ...input, base, label: 'Fit', summaryOnly: true, preview: false }
  const miss = await studio.call('fit_excursion', {
    ...args,
    compare: { checks: [{ objects: ['slide'] }] },
  })
  assert(!miss.passed && !miss.committed)
  assert.deepEqual(miss.trials, [])
  assert.equal(miss.summary.reason, 'comparison')
  assert.equal(miss.summary.gain, 0.5)
  assert.equal(miss.summary.attempts, 8)
  assert.deepEqual(miss.summary.comparison?.checks.pose.firstFailure, { object: 'slide', time: 1.25 })
  const checks = [{ objects: ['slide', 'marker'], start: 1, gain: 0.5 }]
  const saved = await studio.call('fit_excursion', { ...args, compare: { checks } })
  assert(saved.committed && saved.summary.passed)
  assert(Math.abs(saved.summary.travelMm! - 5) < 1e-6)
  assert.equal(saved.summary.geometry?.checks.loop.rules, 1)
  assert.deepEqual(saved.trials, [])
  const comparison = await studio.call('compare_motion', {
    referenceRevision: base,
    referenceMotion: input.motion,
    motion: input.motion,
    checks,
    summaryOnly: true,
  })
  assert.deepEqual(comparison.results, [])
  assert.deepEqual(comparison.summary, saved.summary.comparison)
  const audit = await studio.call('audit_motion', {
    motion: input.motion,
    shot: false,
    planted: ['marker', 'fixed'],
    summaryOnly: true,
  })
  assert.deepEqual(audit.results, [])
  assert.equal(audit.summary?.checks.planted.rules, 2)
  assert.equal(audit.summary?.checks.planted.failedRules, 1)
  assert.equal(audit.summary?.checks.planted.firstFailure?.object, 'marker')
  assert.equal(audit.sha256, saved.sha256)
})
