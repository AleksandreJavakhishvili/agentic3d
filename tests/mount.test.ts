import './isolated.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fixedBatch } from '../src/physics/rigid-runtime.js'
import { rigidWasmFile } from '../src/portable/files.js'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const a = 1,
  b = 41,
  output = 81,
  rows = 96,
  width = 22
function fixture(kind: number, lever = 2) {
  const p = new Float64Array(240)
  p[0] = kind
  for (const i of [a, b]) p[i + 26] = p[i + 39] = 1
  p[b + 22] = 0.5
  p.set([0.25, 0.25, 0.25], b + 4)
  p[b + 35] = lever
  p[b + 29] = -lever
  return p
}

function compare(input: Float64Array, code = 0) {
  const results = [undefined, wasm].map((module) => {
    const batch = fixedBatch('mount_v1', input.length, module)
    batch.packet.set(input)
    assert.equal(batch.run(), code)
    assert.deepEqual(batch.packet.slice(0, output), input.slice(0, output))
    if (code) assert.deepEqual(batch.packet, input)
    return batch.packet
  })
  assert.deepEqual(results[0], results[1])
  return results[0]
}

test('hinge inverse inertia includes the moving mass at offset and leaves the anchor stationary', () => {
  for (const lever of [0, 2, 1e4, 1e6]) {
    const p = compare(fixture(2, lever))
    assert.equal(p[95], 5)
    const axis = rows + 5 * width
    // Parallel-axis theorem for m=2 and Ixx=4. A unit couple induces
    // center speed L/(I+mL²) and zero total speed at the pivot.
    const angular = 1 / (4 + 2 * lever * lever)
    assert.ok(Math.abs(p[axis + 18] / angular - 1) < 1e-10)
    assert.ok(Math.abs(p[axis + 10] * 0.5 - lever * p[axis + 15]) < 1e-11)
    assert.equal(p[axis + 19], 1)
  }
})

test('all mount types return independent constrained rows with the free axis last', () => {
  for (const kind of [0, 1, 2, 3]) {
    const input = fixture(kind)
    input[b + 27] = 7
    const p = compare(input)
    assert.equal(p[95], [3, 6, 5, 5][kind])
    assert.equal(p[81], kind === 3 ? 7 : 0)
    assert.equal(p[94], 7)
    // Apply each projected response to every earlier Jacobian.
    for (let i = 0; i < (kind === 0 ? 3 : 6); i++) {
      for (let j = 0; j <= i; j++) {
        let projected = 0
        for (let k = 0; k < 9; k++)
          projected += p[rows + j * width + k] * p[rows + i * width + 9 + k] * (k < 3 ? 0.5 : 1)
        assert.ok(Math.abs(projected - (j === i ? p[rows + i * width + 18] : 0)) < 1e-12)
      }
    }
  }
})

test('axis restrictions, conflicting spin and singular geometry reject before publishing output', () => {
  const input = fixture(2)
  input.fill(7, output)
  input[b + 1] = 1
  assert.equal(compare(input)[95], 3)
  input[b + 1] = 0
  input[b + 2] = 1
  compare(input, -4)
  input[b + 32] = 1
  compare(input, -3)
  input[b + 32] = 0
  input[b + 22] = 0
  compare(input, -2)
  compare(input.slice(0, -1), -1)
  input[b + 30] = NaN
  compare(input, -1)
})
