import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../src/portable/files.js'
import { routeMotion, openStudio, evaluate, glb, auditGlbGaps } from '../src/sdk.js'
import { patch, frameSampler } from '../src/scene.js'
import example from '../examples/mesh.json' with { type: 'json' }

const block = { shape: 'box', dimensions: [2, 2, 2], position: [0, 0, 0], material: 'clay' }
const scene = {
  ...example,
  parts: {
    carrier: { ...block, position: [-8, -4, 0] },
    payload: { ...block, parent: 'carrier', position: [0, 4, 0] },
    barrier: block,
    ceiling: { ...block, dimensions: [30, 2, 2], position: [0, 0, 4] },
  },
  animation: {
    duration: 1,
    tracks: [
      {
        target: 'parts.carrier.position',
        keys: [
          { time: 0, value: [-8, -4, 0] },
          { time: 1, value: [8, -4, 0] },
        ],
      },
      {
        target: 'parts.barrier.position',
        keys: [
          { time: 0, value: [1, 0, 0] },
          { time: 1, value: [-1, 0, 0] },
        ],
      },
    ],
  },
}
const frame = evaluate(scene)
const options = {
  root: 'carrier',
  pairs: ['barrier', 'ceiling'].map((second) => ({ first: 'payload', second, min: 0.5 })),
  maxShiftMm: 3,
  maxOffsetSpeedMmS: 20,
  directions: ['+z', '-z'] as ('+z' | '-z')[],
  window: { start: 0.1, end: 0.9 },
  hz: 40,
  candidates: [20],
  maxRefinements: 3,
}
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
test('route an attached payload under a moving barrier with bounded speed and fixed endpoints', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Carrier',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const { revision: base, ...report } = await studio.call('route_motion', { revision, ...options })
  assert.equal(base, revision)
  assert.equal((await studio.call('inspect', {})).revision, revision)
  assert.deepEqual(report, await routeMotion(frame, options, wasm))
  assert.equal(report.status, 'corrected', JSON.stringify(report.attempts))
  assert.equal(report.before.passed, false)
  assert.equal(report.direction, '-z')
  assert.equal(report.peakMm, 2.51)
  assert.ok(report.changes && report.delivery?.selected)
  const next = evaluate(patch(frame.scene, report.changes))
  assert.deepEqual(next.scene.animation!.tracks[1], frame.scene.animation!.tracks[1])
  const original = frameSampler(frame),
    corrected = frameSampler(next)
  for (const t of [0, 0.05, 0.1, 0.9, 0.95, 1])
    assert.deepEqual(corrected(t).model.objects.payload.matrix, original(t).model.objects.payload.matrix)
  const keys = next.scene.animation!.tracks[0].keys
  const offset = (time: number) =>
    corrected(time).model.objects.payload.matrix[14] - original(time).model.objects.payload.matrix[14]
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1].time,
      b = keys[i].time
    const speed = Math.abs(offset(b) - offset(a)) / (b - a)
    assert.ok(speed <= options.maxOffsetSpeedMmS + 1e-9)
    assert.ok(Math.abs(offset(b)) <= options.maxShiftMm)
  }
  const bytes = await glb(next, report.delivery.selected.options)
  const audit = await auditGlbGaps(bytes, { pairs: options.pairs, continuous: true, hz: 100 })
  assert.equal(audit.passed, true)
  assert.equal(audit.sha256, report.delivery.selected.sha256)
  assert.equal((await routeMotion(next, options)).status, 'unchanged')
})
test('limits and exported motion checks fail closed', async () => {
  for (const limits of [
    { maxShiftMm: 2 },
    { maxOffsetSpeedMmS: 1 },
    { directions: ['+z'] as '+z'[] },
    { candidates: [1], maxRefinements: 0 },
  ]) {
    const result = await routeMotion(frame, { ...options, ...limits })
    assert.equal(result.status, 'failed')
    assert.equal(result.changes, null)
  }
  await assert.rejects(routeMotion(frame, { ...options, root: 'payload' }), /top-level/)
  await assert.rejects(
    routeMotion(frame, { ...options, pairs: [{ first: 'carrier', second: 'payload', min: 1 }] }),
    /independent/,
  )
})

test('subframe source collision triggers routing even when the sampled grid misses it', async () => {
  const crossing = evaluate({
    ...scene,
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.carrier.position',
          keys: [
            { time: 0, value: [-8, -4, 0] },
            { time: 1, value: [24, -4, 0] },
          ],
        },
      ],
    },
  })
  const settings = { ...options, hz: 2, window: undefined, maxOffsetSpeedMmS: 40, candidates: [32] }
  const bytes = await glb(crossing, { motion: { fps: 1 } })
  assert.equal((await auditGlbGaps(bytes, { pairs: settings.pairs, hz: 2 })).passed, true)
  const unresolved = await routeMotion(crossing, { ...settings, maxDepth: 0 })
  assert.equal(unresolved.status, 'unresolved')
  assert.equal(unresolved.changes, null)
  const result = await routeMotion(crossing, settings)
  assert.equal(result.before.results[0].witness?.sample, 0.25)
  assert.equal(result.status, 'corrected')
  assert.ok(result.after?.passed)
})
test('a shortcut introduced only by baking is repaired without editing the source', async () => {
  const safe = evaluate({
    ...scene,
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.carrier.position',
          keys: [
            { time: 0, value: [-8, -4, 0] },
            { time: 0.5, value: [0, -4, -5] },
            { time: 1, value: [8, -4, 0] },
          ],
        },
      ],
    },
  })
  const result = await routeMotion(safe, { ...options, candidates: [1], maxRefinements: 1 })
  assert.equal(result.before.passed, true)
  assert.equal(result.status, 'unchanged')
  assert.equal(result.changes, null)
  assert.deepEqual(result.delivery?.selected?.options.motion.extraTimes, [0.5])
})
