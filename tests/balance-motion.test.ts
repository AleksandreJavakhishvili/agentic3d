import './isolated.js'
import { captureVertices, vertexDrift } from '../src/mesh-packet.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../src/portable/files.js'
import { solveMotion } from '../src/balance-motion.js'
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
  assert.equal(sliding.changes, undefined)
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
  assert.equal(result.changes, undefined)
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
