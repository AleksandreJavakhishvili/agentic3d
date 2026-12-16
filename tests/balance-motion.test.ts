import './isolated.js'
import { captureVertices, vertexDrift } from '../src/mesh-packet.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../src/portable/files.js'
import { solveMotion, solveKeyMotion } from '../src/balance-motion.js'
import { evaluate, openStudio } from '../src/sdk.js'
import carriage from '../examples/carriage.json' with { type: 'json' }

test('native and browser share a minimum correction across all footprints', () => {
  const polygon: [number, number][] = [
    [-4, -4],
    [4, -4],
    [4, 4],
    [-4, 4],
  ]
  for (const module of [undefined, new WebAssembly.Module(readFileSync(rigidWasmFile))]) {
    const sample = (x: number, y: number) => ({ polygon, load: [x, y] as [number, number] })
    assert.deepEqual(solveMotion([sample(6, 0), sample(0, -5)], 1, module), [-3, 2])
    assert.equal(solveMotion([sample(6, 0), sample(-6, 0)], 1, module), null)
  }
})
test('agent previews, verifies and applies a bounded offset without retiming', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = structuredClone(carriage)
  const keys = scene.animation.tracks[0].keys
  keys[0].value[0] = keys[2].value[0] = 0
  keys[1].value[0] = 15
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Off balance',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const args = {
    revision,
    objects: ['left', 'right'],
    planeZ: 0,
    times: [0, 1, 2, 3, 4],
    minMargin: 2,
    loads: [{ object: 'payload', kg: 3 }],
  }
  const fit = { ...args, root: 'sled', maxShiftMm: 5 }
  const result = await studio.call('balance_motion', fit)
  assert.equal(result.status, 'corrected')
  assert.equal(result.before.passed, false)
  assert.equal(result.after.passed, true)
  assert.deepEqual(
    result.changes.animation.tracks[0].keys.map((k) => [k.time, k.value]),
    [
      [0, [-5, 0, 11.5]],
      [2, [10, 0, 11.5]],
      [4, [-5, 0, 11.5]],
    ],
  )
  assert.equal((await studio.call('balance_motion', { ...fit, maxShiftMm: 4 })).status, 'limit')
  assert.equal((await studio.call('balance_motion', { ...fit, minMargin: 6 })).status, 'infeasible')
  const sliding = await studio.call('balance_motion', {
    ...fit,
    inertial: { gravityMmS2: [0, 0, -9810], staticFriction: 0 },
    maxShiftMm: 10,
  })
  assert.equal(sliding.status, 'rejected')
  assert.ok(!('changes' in sliding))
  assert.equal((await studio.call('inspect', {})).revision, revision)
  const edit = await studio.call('edit', {
    base: result.revision,
    changes: result.changes,
    label: 'Center travel',
  })
  assert.equal((await studio.call('audit_support', { ...args, revision: edit.revision })).passed, true)
  assert.equal(
    (await studio.call('balance_motion', { ...fit, revision: edit.revision })).status,
    'balanced',
  )
})

test('a root cannot fix its own balance by moving both supports', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = JSON.parse(JSON.stringify(carriage))
  for (const name of ['left', 'right']) {
    scene.parts[name].parent = 'sled'
    scene.parts[name].position[2] = -9
  }
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Moving supports',
    scene,
  })
  const result = await studio.call('balance_motion', {
    revision,
    root: 'sled',
    objects: ['left', 'right'],
    planeZ: 0,
    times: [0, 2, 4],
    minMargin: 2,
    loads: [{ object: 'payload', kg: 1, centerMm: [14, 0, 0] }],
    maxShiftMm: 10,
  })
  assert.equal(result.status, 'movedSupport')
  assert.equal(result.driftMm, 4)
  assert.ok(!('changes' in result))
})

test('shared instances retain independent world-space drift witnesses on native and WASM', () => {
  const model = evaluate(JSON.parse(JSON.stringify(carriage))).model
  const names = ['left', 'right']
  model.objects.right.mesh = model.objects.left.mesh
  const shifted = structuredClone(model)
  shifted.objects.right.matrix[12] += 3
  shifted.objects.right.matrix[14] -= 4
  for (const module of [undefined, new WebAssembly.Module(readFileSync(rigidWasmFile))]) {
    const snapshot = captureVertices(model, names, module)
    assert.equal(vertexDrift(model, names, snapshot, module), 0)
    assert.equal(vertexDrift(shifted, names, snapshot, module), 5)
    assert.throws(() => vertexDrift(model, names, snapshot.slice(1), module), /Mismatched/)
  }
})

test('inertial projection preserves the loop and fits both travel directions on two grids', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = JSON.parse(JSON.stringify(carriage))
  const track = scene.animation.tracks[0]
  track.interpolation = 'smoothstep'
  track.keys[0].value[0] = track.keys[2].value[0] = -15
  track.keys[1].value[0] = 15
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Sway',
    scene,
  })
  const input = {
    revision,
    root: 'sled',
    objects: ['left', 'right'],
    planeZ: 0,
    minMargin: 2,
    loads: [{ object: 'payload', kg: 1 }],
    times: [0, 1, 2, 3, 4],
    inertial: { gravityMmS2: [0, 0, -9810] as [number, number, number], staticFriction: 0.6 },
    maxShiftMm: 10,
    refineStep: 0.1,
  }
  const constant = await studio.call('balance_motion', input)
  assert.equal(constant.status, 'infeasible')
  const fit = await studio.call('balance_motion', { ...input, mode: 'keys' })
  assert.equal(fit.status, 'corrected')
  assert.ok(fit.after.passed && fit.refinedAfter?.passed)
  assert.equal(fit.refinedAfter.sampleCount, 39)
  const shifts = fit.keyShifts!
  assert.deepEqual(shifts[0].shiftXY, shifts[2].shiftXY)
  assert.ok(shifts[0].shiftXY[0] > 4 && shifts[1].shiftXY[0] < -5)
  assert.equal(fit.changes.animation.tracks[0].interpolation, 'smoothstep')
  const bounded = await studio.call('balance_motion', { ...input, mode: 'keys', maxShiftMm: 2 })
  assert.equal(bounded.status, 'unresolved')
  assert.ok(!('changes' in bounded))
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

test('native and WASM agree on unequal sample spacing and inertia', () => {
  const animation = evaluate(JSON.parse(JSON.stringify(carriage))).scene.animation!
  animation.loop = false
  const track = animation.tracks[0]
  track.keys[1].time = 1
  track.keys[2].time = 3
  const polygon: [number, number][] = [
    [-4, -4],
    [4, -4],
    [4, 4],
    [-4, 4],
  ]
  // Weights [-1/6,5/4,-1/12] include a quarter second squared of inertia.
  const weights = [-1 / 6, 5 / 4, -1 / 12]
  const norm = weights.reduce((s, w) => s + w * w, 0)
  for (const module of [undefined, new WebAssembly.Module(readFileSync(rigidWasmFile))]) {
    const fit = solveKeyMotion(
      animation,
      track,
      [0, 1, 3],
      [{ polygon, load: [6, 0], accelerationFactor: 0.25 }],
      1,
      5,
      module,
    )!
    fit.forEach(({ shiftXY: [x, y] }, i) => {
      assert.ok(Math.abs(x + (3 * weights[i]) / norm) < 1e-10)
      assert.equal(y, 0)
    })
  }
})

test('refinement detects an unseen excursion even if both endpoints already pass', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Missed excursion',
    scene: JSON.parse(JSON.stringify(carriage)),
  })
  const input = {
    revision,
    root: 'sled',
    objects: ['left', 'right'],
    planeZ: 0,
    minMargin: 2,
    loads: [{ object: 'payload', kg: 1 }],
    times: [0, 4],
    maxShiftMm: 22,
    mode: 'keys' as const,
  }
  assert.equal((await studio.call('balance_motion', input)).status, 'balanced')
  const fit = await studio.call('balance_motion', { ...input, refineStep: 0.25 })
  assert.equal(fit.status, 'corrected')
  assert.equal(fit.before.passed, true)
  assert.equal(fit.refinedBefore?.passed, false)
  assert.equal(fit.refinedAfter?.passed, true)
  assert.deepEqual(
    fit.keyShifts?.map((k) => k.shiftXY[0]),
    [0, -20, 0],
  )
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

test('cubic inertial correction agrees across native and WASM with four active controls', () => {
  const animation = evaluate(JSON.parse(JSON.stringify(carriage))).scene.animation!
  animation.loop = false
  const track = animation.tracks[0]
  track.interpolation = 'bspline'
  track.keys = [0, 1, 2, 3].map((time) => ({ time, value: [0, 0, 0] as [number, number, number] }))
  const polygon: [number, number][] = [
    [-4, -4],
    [4, -4],
    [4, 4],
    [-4, 4],
  ]
  // At 1.5 the basis is [1,23,23,1]/48. Subtract 1/8 of
  // the second difference on a grid with dt=0.5 s.
  const w = [-2, 26, 26, -2].map((x) => x / 48)
  const norm = w.reduce((s, x) => s + x * x, 0)
  for (const module of [undefined, new WebAssembly.Module(readFileSync(rigidWasmFile))]) {
    const fit = solveKeyMotion(
      animation,
      track,
      [1, 1.5, 2],
      [{ polygon, load: [6, 0], accelerationFactor: 0.125 }],
      1,
      5,
      module,
    )!
    fit.forEach(({ shiftXY: [x, y] }, i) => {
      assert.ok(Math.abs(x + (3 * w[i]) / norm) < 1e-9)
      assert.equal(y, 0)
    })
  }
})

test('balance_export returns a revision-safe edit only after checking each delivery rate', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = structuredClone(carriage)
  const keys = scene.animation.tracks[0].keys
  keys[0].value[0] = keys[2].value[0] = 0
  keys[1].value[0] = 15
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Offset',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const options = {
    revision,
    root: 'sled',
    maxShiftMm: 12,
    sourceHz: 8,
    refineStep: 1 / 16,
    candidates: [8],
    reservesMm: [1, 2],
    support: {
      objects: ['left', 'right'],
      planeZ: 0,
      minMargin: 2,
      loads: [{ object: 'payload', kg: 3 }],
      rates: [4, 8],
      inertial: { gravityMmS2: [0, 0, -9810] as [number, number, number] },
    },
  }
  const failed = await studio.call('balance_export', { ...options, maxShiftMm: 1 })
  assert.equal(failed.selected, null)
  assert.equal(failed.changes, null)
  const result = await studio.call('balance_export', options)
  assert.ok(result.changes, JSON.stringify(result.attempts))
  assert.equal((await studio.call('inspect', {})).revision, revision)
  const { revision: rev } = await studio.call('edit', {
    base: revision,
    label: 'Transfer',
    changes: result.changes,
  })
  const { rates, ...support } = options.support
  for (const hz of rates) {
    const audit = await studio.call('audit_glb_support', {
      revision: rev,
      ...support,
      hz,
      motion: { fps: 8 },
      shot: false,
    })
    assert.equal(audit.passed, true)
    assert.equal(audit.sha256, result.selected?.sha256)
  }
})
