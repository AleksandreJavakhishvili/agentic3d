import './isolated.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Quaternion, Vector3 } from 'three'
import { rigidWasmFile } from '../src/portable/files.js'
import { inertialReaction, inertialReactionBatch } from '../src/support-forces.js'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const masses = [{ kg: 1 }, { kg: 1, inertiaKgMm2: [2000, 0, 0, 0, 2000, 0, 0, 0, 3000] }]
const options = { gravityMmS2: [-3000, -4000, -10000], staticFriction: 0.5 }
function pose(seconds: number, rotation = new Quaternion(), z = 12) {
  return {
    seconds,
    points: [new Vector3(0, 0, z), new Vector3(10, 0, 12)],
    orientations: [undefined, rotation],
  }
}

test('native and WASM reuse mixed loads across uneven intervals and separation', () => {
  const a = pose(-1)
  const b = pose(0)
  // Negate the endpoint quaternion. The shortest turn is still +90 degrees.
  const c = pose(2, new Quaternion(0, 0, -Math.SQRT1_2, -Math.SQRT1_2))
  const expected = inertialReaction(a, b, c, masses, 2, options)
  assert.deepEqual(expected.loadXY, [2, -4])
  assert.equal(expected.reaction.sliding, false)
  assert.equal(expected.reaction.requiredFriction, 0.5)
  assert.ok(Math.abs(expected.reaction.spinTorqueNmm![2] - Math.PI / 2) < 1e-12)
  assert.ok(Math.abs(expected.reaction.yawMomentNmm! - Math.PI / 2) < 1e-12)
  for (const module of [undefined, wasm]) {
    const solve = inertialReactionBatch(masses, 2, options, module)
    const first = solve(a, b, c)
    const separated = solve(a, b, pose(2, new Quaternion(), -120000))
    assert.equal(separated.loadXY, null)
    assert.equal(separated.reaction.requiredFriction, null)
    assert.equal(separated.reaction.sliding, null)
    assert.equal(separated.reaction.yawMomentNmm, null)
    assert.deepEqual(separated.reaction.momentAtReferenceNmm, [-80, -40, 40])
    assert.deepEqual(separated.reaction.spinTorqueNmm, [0, 0, 0])
    assert.throws(() => solve(a, a, c), /Invalid sample spacing/)
    for (const t of [-1, 2]) {
      const half = pose(t, new Quaternion(1, 0, 0, 0))
      assert.throws(() => solve(t < 0 ? half : a, b, t > 0 ? half : c), /Ambiguous half-turn/)
    }
    assert.deepEqual(first, expected)
    assert.deepEqual(solve(a, b, c), expected)
  }
})

test('constant spin rotates the gyroscopic couple from body to world axes', () => {
  const loads = [{ kg: 1 }, { kg: 1, inertiaKgMm2: [2000, 0, 500, 0, 2000, 0, 500, 0, 2000] }]
  const sample = (t: number) =>
    pose(t, new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2 + t))
  for (const module of [undefined, wasm]) {
    const solve = inertialReactionBatch(loads, 2, options, module)
    const { reaction } = solve(sample(-0.5), sample(0), sample(1))
    // At 1 rad/s the body Y couple is 500 kg mm²/s². The central rotation maps Y to -X.
    const [x, y, z] = reaction.spinTorqueNmm!
    assert.ok(Math.abs(x + 0.5) < 1e-12 && Math.abs(y) < 1e-12 && Math.abs(z) < 1e-12)
  }
})
