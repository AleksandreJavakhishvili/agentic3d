import './isolated.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { rigidWasmFile } from '../src/portable/files.js'
import { fixedBatch, variableBatch } from '../src/physics/rigid-runtime.js'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const props = 5,
  velocity = props + 34 * 2,
  motor = velocity + 15 * 2
function fixture(module: WebAssembly.Module | undefined, count = 1) {
  const batch = fixedBatch('travel_v1', motor + 32 * count, module)
  const p = batch.packet
  p.set([2, count, 1, 0, 0])
  // Prescribed A and a unit mass B with inverse principal inertias (1,2,3).
  for (const at of [props, props + 34]) {
    p.set([1, 2, 3], at + 4)
    p[at + 23] = p[at + 27] = 1
  }
  p[props + 34 + 22] = 1
  p.set([1, 2, 0, 1, 100, 4], motor)
  const row = motor + 10
  p[row] = p[row + 9] = p[row + 18] = 1
  return batch
}
for (const module of [undefined, wasm]) {
  const label = module ? 'WebAssembly' : 'native'
  test(label + ' motor predictions share live speed and restore a probe exactly', () => {
    const b = fixture(module, 2)
    const p = b.packet
    p.copyWithin(motor + 32, motor, motor + 32)
    // With h=damping=1 the first motor adds 2 and the second adds 1.
    assert.equal(b.run(), 0)
    assert.equal(p[velocity + 6], 3)
    assert.equal(b.run(), -1, 'nested prediction would overwrite saved momentum')
    p.set([0, 1], 2)
    assert.equal(b.run(), 0)
    assert.equal(p[velocity + 6], 0)
    assert.equal(b.run(), -1)
    p.set([1, 0], 2)
    p[props + 34 + 23] = 0
    assert.equal(b.run(), 0)
    assert.equal(p[velocity + 6], 0)
  })
  test(label + ' capped acceleration, unilateral travel and full external load', () => {
    for (const sign of [-1, 1])
      for (const mode of [0, 1]) {
        const b = fixture(module)
        const p = b.packet
        p[props + 34 + 28] = 2 * sign
        p.set([mode, 2, 4, 100 * sign, 0, 1, -2.5, 2.5], motor + 2)
        assert.equal(b.run(), 0)
        // External acceleration contributes 1 mm in 1 second. The permitted
        // motor drift is 1.5 mm even though saturation would permit 2 mm.
        assert.equal(p[velocity + 6], 1.5 * sign)
        p[3] = 1
        assert.equal(b.run(), 0)
        assert.equal(p[velocity + 6], 2 * sign)
      }
  })
  test(label + ' free exponential travel integrates the continuous displacement', () => {
    const b = fixture(module)
    b.packet[motor + 2] = 1
    assert.equal(b.run(), 0)
    assert.ok(Math.abs(b.packet[velocity + 6] - 4 / Math.E) < 1e-14)
  })
  test(label + ' prediction removes angular momentum in the rotated inertia frame', () => {
    const b = fixture(module),
      p = b.packet
    const row = motor + 10
    p[row] = p[row + 9] = 0
    p[row + 3] = -1
    p[row + 6] = p[row + 15] = 1
    assert.equal(b.run(), 0)
    assert.equal(p[velocity + 9], 2)
    // Rotate 90 degrees about Z. A world X impulse of 2 now contributes
    // 4 rad/s. Preserve the other 0.25 rad/s from physical motion.
    p.set([0, 0, Math.SQRT1_2, Math.SQRT1_2], props + 34 + 24)
    p[velocity + 9] = 4.25
    p[3] = 1
    assert.equal(b.run(), 0)
    assert.ok(Math.abs(p[velocity + 9] - 0.25) < 1e-14)
    assert.ok(Math.abs(p[velocity + 10]) < 1e-14)
  })
  test(label + ' invalid travel packets fail before a prediction can be used', () => {
    for (const [at, value] of [
      [0, 3],
      [1, -1],
      [2, 0],
      [motor, 0],
      [motor + 1, 1],
      [motor + 2, 3],
      [motor + 3, -1],
      [motor + 4, NaN],
      [motor + 28, 0],
    ]) {
      const b = fixture(module)
      b.packet[at] = value
      assert.equal(b.run(), -1)
      assert.equal(b.packet[4], 0)
    }
    const b = fixture(module)
    assert.equal(b.run(), 0)
    b.packet.set([0.5, 1], 2)
    assert.equal(b.run(), -1)
  })
}

for (const module of [undefined, wasm]) {
  const label = module ? 'WebAssembly' : 'native'
  test(label + ' tick scheduler measures equilibrium using both angular and linear loads', () => {
    const batch = fixedBatch('schedule_v3', 16 + 58, module)
    const p = batch.packet
    p.set([0.1, 0, 0.1, 0])
    // damping=10, target=2, projected load=5 and observed speed=2.5.
    p.set([10, -1, 0.01, 0, 2, 0, 1, 8], 16)
    const axis = 16 + 12
    p[axis] = p[axis + 9] = p[axis + 15] = p[axis + 18] = 1
    p[axis + 28] = 2.5
    p[axis + 40] = 2
    p[axis + 43] = 3
    assert.equal(batch.run(), 0)
    assert.deepEqual([...p.slice(4, 7)], [1, 1, 1])
    p[axis + 43] = 2
    assert.equal(batch.run(), 0)
    assert.deepEqual([...p.slice(4, 7)], [1, 10, 0])
    p[axis + 18] = 0
    assert.equal(batch.run(), -1)
  })

  test(label + ' preparation retains the lock impulse and removes the temporary half kick', () => {
    const at = 9 + 15 + 22,
      state = at + 12,
      inertia = state + 11 + 2 + 1,
      loads = inertia + 52 + 5
    const batch = variableBatch('joint_v5', module)
    const p = batch.resize(loads + 1 + 12)
    p.set([0, 2, 1, 0.5, 0, 1, 0, at, 0])
    p.set([1, 2, 0, 1, 1, 0, -1, 1], 9)
    // Lock v_x + spin_z on body 2, with unit inverse mass and inertia.
    const r = 9 + 15
    for (const i of [0, 8, 9, 17]) p[r + i] = 1
    p[r + 18] = 2
    p[inertia + 25] = p[inertia + 51] = 1
    p.set([1, 1, 1], inertia + 26 + 4)
    p[loads] = 1
    p.set([4, 0, 0, 0, 0, 12], loads + 7)
    assert.equal(batch.run(), 0)
    // The half kick is (1,3), so the bilateral impulse is -2.
    assert.equal(p[state + 3], -2)
    assert.deepEqual([...p.slice(at + 6, at + 12)], [-2, 0, 0, 0, 0, -2])
    p[loads] = 2
    assert.equal(batch.run(), -1)
  })
}

for (const module of [undefined, wasm]) {
  const label = module ? 'WebAssembly' : 'native'
  const at = 9 + 15 + 22,
    state = at + 12,
    cap = state + 11 + 2,
    inertia = cap + 1,
    loads = inertia + 52 + 5,
    report = loads + 1 + 12
  // A unit mass translates on X against a fixed endpoint for half a second.
  function motor(kind: number, observe = true) {
    const batch = variableBatch('joint_v6', module)
    const p = batch.resize(report + (observe ? 8 : 0) + 1)
    p.fill(0)
    p.set([0, 2, 1, 0.5, 0, 1, 0, at, 0])
    p.set([1, 2, 0, 1, 0, kind, -1, 0.25, 2, 0, 100, 4, 0, 0, 0], 9)
    const axis = 9 + 15
    p[axis] = p[axis + 9] = p[axis + 18] = 1
    p[inertia + 25] = p[inertia + 51] = 1
    p[p.length - 1] = Number(observe)
    return batch
  }
  test(label + ' authored motors derive gains, impulse caps and free exponential motion', () => {
    const position = motor(2, false)
    position.packet.set([4, 100, 5, 2], 9 + 9)
    assert.equal(position.run(), 0)
    assert.equal(position.packet[state], 2)
    const velocity = motor(3)
    velocity.packet[9 + 10] = 2
    assert.equal(velocity.run(), 0)
    assert.equal(velocity.packet[cap], 1)
    assert.equal(velocity.packet[state], 1)
    const integrated = motor(5)
    assert.equal(integrated.run(), 0)
    const p = integrated.packet
    assert.equal(p[report + 3], 1)
    assert.ok(Math.abs(p[state] - 4 * (1 - Math.exp(-1))) < 1e-14)
    assert.equal(p[report + 6], p[state])
    assert.ok(Math.abs(p[report + 7] - 4 / Math.E) < 1e-14)
  })
  test(
    label + ' predicted limits report excess during preparation while passive stops enforce travel',
    () => {
      for (const kind of [1, 4, 5, 6]) {
        const batch = motor(kind)
        const p = batch.packet
        p[9 + 13] = p[loads] = 1
        p[at + 6] = 2
        assert.equal(batch.run(), 0)
        assert.equal(p[at + 6], kind === 1 ? 0.5 : 2)
        assert.equal(p[state + 1], kind === 1 ? -1.5 : 0)
        assert.equal(p[report + 2], kind === 1 ? 0 : 1.5)
      }
    },
  )
  test(label + ' rejects invalid motor settings and observation flags', () => {
    for (const [i, v] of [
      [9 + 9, 1],
      [9 + 10, -1],
      [9 + 14, 1],
      [report + 8, 2],
    ]) {
      const batch = motor(3)
      batch.packet[i] = v
      assert.equal(batch.run(), -1)
    }
  })
}
