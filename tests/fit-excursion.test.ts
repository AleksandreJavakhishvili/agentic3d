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

test('retry a faded edit under the same comparison, geometry and attempt limits', async (t) => {
  const dense = structuredClone(scene)
  dense.animation!.tracks[0].keys = Array.from({ length: 17 }, (_, i) => {
    const j = i % 8
    const x = [0, 2, 4, 2, 0, -1, -2, -1][j]
    const y = -[0, 2, 5, 8, 9, 8, 5, 2][j]
    return { time: i / 8, value: [x, y, 10 - 2.5 * Math.abs(j - 4)] as [number, number, number] }
  })
  const options = {
    ...input,
    motion: { fps: 8 },
    fade: 0.25,
    maxAttempts: 3,
    compare: {
      checks: [
        { objects: ['slide', 'marker'], end: 1 },
        { objects: ['marker'], start: 1, gain: 0.5 },
      ],
    },
  }
  const miss = await fitExcursionGlb(dense, options)
  assert(!miss.bytes && !miss.passed && miss.summary.reason === 'comparison')
  const retry = { ...options, retryWithoutFade: true }
  const fit = await fitExcursionGlb(dense, retry)
  assert(fit.bytes && fit.passed)
  assert.deepEqual(fit, await fitExcursionGlb(dense, retry, wasm))
  assert.deepEqual(
    fit.trials.map((t) => [t.fade, t.reason]),
    [
      [0.25, 'ratio'],
      [0.25, 'comparison'],
      [0, undefined],
    ],
  )
  assert.equal(fit.summary.fade, 0)
  const { reference, window } = fit.summary.rangesMm!
  for (const [axis, value] of Object.entries({ x: 6, y: 9, z: 10 }) as ['x' | 'y' | 'z', number][]) {
    assert(Math.abs(reference[axis] - value) < 0.00001)
    assert(Math.abs(window[axis] - value / 2) < 0.00001)
  }
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Dense clip',
    scene: dense,
  })
  const args = { ...retry, base, label: 'Retry', preview: false, summaryOnly: true }
  for (const override of [
    { maxAttempts: 2 },
    { compare: { checks: [{ objects: ['slide'], start: 1, gain: 0.8 }] } },
  ]) {
    const rejected = await studio.call('fit_excursion', { ...args, ...override })
    assert(!rejected.committed && !rejected.passed)
    assert.equal((await studio.call('inspect', {})).revision, base)
  }
  const saved = await studio.call('fit_excursion', args)
  assert(saved.committed)
  assert.deepEqual(saved.summary, fit.summary)
  assert(Object.is((dense.animation!.tracks[0].keys[0].value as number[])[1], -0))
  const stored = await studio.call('audit_motion', {
    revision: saved.revision,
    motion: options.motion,
    shot: false,
    ...input.geometry,
  })
  assert.equal(stored.sha256, fit.sha256)
  assert.equal(saved.sha256, fit.sha256)
})

test('support retries preserve the gain and remap contacts, waypoints, extra poses and source comparisons', async (t) => {
  const support = {
    objects: ['fixed'],
    planeZ: -0.5,
    loads: [{ object: 'slide', kg: 1 }],
    rates: [4, 8],
    inertial: { gravityMmS2: [0, 0, -200] as [number, number, number], staticFriction: 0.6 },
  }
  const checks = [
    { objects: ['marker', 'slide'], end: 1 },
    { objects: ['marker'], start: 1, gain: 0.5 },
  ]
  const locked = {
    ...input,
    motion: { fps: 4, extraTimes: [0.0625, 0.125] },
    compare: { checks, grid: 'both' as const, substeps: 2 },
    geometry: {
      ...input.geometry,
      contacts: [{ object: 'fixed', start: 0.5, end: 1.25 }],
      waypoints: [{ object: 'slide', time: 1.5, centerMm: [0, 0, 5] as [number, number, number] }],
    },
    support,
    maxAttempts: 3,
  }
  const args = { ...locked, timeScales: [2, 2] }
  const rejected = await fitExcursionGlb(scene, locked)
  assert(!rejected.bytes && rejected.summary.reason === 'support')
  const fit = await fitExcursionGlb(scene, args)
  assert.deepEqual(
    fit.trials.map((t) => t.reason),
    ['ratio', 'support', undefined],
  )
  assert(fit.bytes && fit.audit && fit.changes)
  assert.deepEqual(fit, await fitExcursionGlb(scene, args, wasm))
  assert.equal(fit.summary.timeScale, 2)
  assert.equal(fit.changes.animation.duration, 4)
  assert.deepEqual(fit.options.motion.extraTimes, [0.125])
  assert.equal(fit.audit.results.find((r) => r.kind === 'waypoint')?.time, 3)
  assert.equal(fit.audit.results.find((r) => r.kind === 'contact')?.start, 1)
  assert.deepEqual(
    fit.summary.support?.map((r) => r.sampleCount),
    [15, 31],
  )
  assert.deepEqual(fit.bytes, await glb(evaluate({ ...scene, ...fit.changes }), fit.options))
  const original = await glb(evaluate(scene), { motion: locked.motion, shot: false })
  await assert.rejects(compareGlbMotion(original, fit.bytes, { checks }), /timeScale/)
  await assert.rejects(compareGlbMotion(original, fit.bytes, { checks, timeScale: 1.5 }), /timeScale/)
  for (const override of [{ maxAttempts: 2 }, { support: { ...support, rates: [4, 8, 16] } }]) {
    const miss = await fitExcursionGlb(scene, { ...args, ...override })
    assert(!miss.bytes && !miss.passed && !miss.changes)
  }
  await assert.rejects(fitExcursionGlb(scene, { ...args, support: undefined }), /inertial/)
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Slide',
    scene,
  })
  const command = { ...args, base, label: 'Slow', preview: false }
  const miss = await studio.call('fit_excursion', { ...command, maxAttempts: 2 })
  assert(!miss.committed && miss.revision === base)
  const saved = await studio.call('fit_excursion', command)
  assert(saved.committed && saved.sha256 === fit.sha256)
  const report = await studio.call('compare_motion', {
    ...locked.compare,
    referenceRevision: base,
    referenceMotion: locked.motion,
    motion: saved.options.motion,
    timeScale: 2,
  })
  assert.deepEqual(report.results, fit.trials.at(-1)?.comparison?.results)
  assert.equal(report.sha256, saved.sha256)
})

test('bake retries precede optional timing changes and share their budget on both backends', async () => {
  const settings = {
    ...input,
    smooth: true,
    motion: { fps: 4, extraTimes: [0.125] },
    maxBakeFps: 8,
    maxAttempts: 5,
    timeScales: [2],
    support: {
      objects: ['fixed'],
      planeZ: -0.5,
      loads: [{ object: 'slide', kg: 1 }],
      rates: [8],
      inertial: { gravityMmS2: [0, 0, -170] as [number, number, number] },
    },
  }
  const fit = await fitExcursionGlb(scene, settings)
  assert.deepEqual(fit, await fitExcursionGlb(scene, settings, wasm))
  assert.deepEqual(
    fit.trials.map((t) => [t.fps, t.reason]),
    [
      [4, 'ratio'],
      [4, 'support'],
      [6, 'support'],
      [8, 'support'],
      [4, undefined],
    ],
  )
  assert.equal(fit.summary.timeScale, 2)
  const direct = await fitExcursionGlb(scene, { ...settings, maxBakeFps: undefined })
  assert.deepEqual(fit.bytes, direct.bytes)
  assert(fit.bytes)
})
