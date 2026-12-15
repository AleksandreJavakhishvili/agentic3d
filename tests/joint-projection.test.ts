import './isolated.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fixedBatch, variableBatch } from '../src/physics/rigid-runtime.js'
import { rigidWasmFile } from '../src/portable/files.js'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))

// A ball joint at the centers of two equal masses with a 2 mm gap.
function fixture(h: number) {
  const p = new Float64Array(174)
  p.set([3, 1, 1, h])
  p[10] = 2
  p[22] = p[29] = 1
  p[23] = 2
  for (let i = 0; i < 3; i++) {
    const r = 42 + 22 * i
    p[r + i] = p[r + 9 + i] = 1
    p[r + 18] = 2
  }
  return p
}
function project(p: Float64Array, code = 0) {
  const results = [undefined, wasm].map((module) => {
    const batch = fixedBatch('project_v1', p.length, module)
    batch.packet.set(p)
    assert.equal(batch.run(), code)
    if (code) assert.deepEqual(batch.packet, p)
    return batch.packet
  })
  assert.deepEqual(results[0], results[1])
  return results[0]
}

test('curvature impulses conserve momentum while inherited gaps leave velocities alone', () => {
  for (const h of [0, 0.25]) {
    const result = project(fixture(h))
    assert.equal(result[8], 2)
    assert.equal(result[16], 1)
    assert.equal(result[23], 1)
    assert.equal(result[30], h ? 4 : 0)
    assert.equal(result[36], h ? -4 : 0)
  }
})

test('a predicted stop suppresses repeat without adding velocity', () => {
  const p = fixture(0.25)
  // Replace X lock by an angular lock. Axial travel is limited to 1 mm.
  p.fill(0, 42, 64)
  p[42 + 6] = p[42 + 15] = p[42 + 18] = 1
  p[10] = 0
  p.set([1, 2, -1, 1], 4)
  const axis = 42 + 3 * 22
  p[axis] = p[axis + 9] = 1
  p[axis + 18] = 2
  const result = project(p)
  assert.equal(result[9], 1)
  assert.equal(result[23] - result[16], 1)
  assert.deepEqual(result.slice(30, 42), p.slice(30, 42))
})

test('projection rejects singular rows, invalid limits, and nonfinite errors before publication', () => {
  for (const [index, value] of [
    [0, 7],
    [10, NaN],
    [42 + 22 + 18, 0],
    [4, 2],
    [29, 0],
  ]) {
    const p = fixture(1)
    p[index] = value
    project(p, -1)
  }
  const reversed = fixture(1)
  reversed.set([1, 0, 2, -2], 4)
  project(reversed, -1)
})

test('coupled correction caps rotation and rejects excessive drift across bodies', () => {
  const results = [undefined, wasm].map((module) => {
    const batch = variableBatch('displace_v1', module)
    const input = new Float64Array(39)
    input[7] = input[26] = 1
    input[14] = 2
    input[36] = 1
    for (const h of [0.25, 0]) {
      input[0] = h
      batch.resize(input.length).set(input)
      assert.equal(batch.run(), h ? -2 : 0)
    }
    const out = batch.packet.slice()
    assert.equal(out[1], 2)
    assert.equal(out[8], 0)
    assert.ok(Math.abs(out[23] - Math.sin(0.25)) < 1e-15)
    input[0] = 0.25
    input[36] = 0.125
    batch.packet.set(input)
    assert.equal(batch.run(), 0)
    assert.equal(batch.packet[8], 8)
    assert.equal(batch.packet[30], 0.5)
    return [out, batch.packet]
  })
  assert.deepEqual(results[0], results[1])
})

test('rotation-locked sliders need only two transverse rows', () => {
  const p = fixture(0)
  p[0] = 2
  p.fill(NaN, 42 + 2 * 22)
  const out = project(p)
  assert.equal(out[16], 1)
  assert.equal(out[23], 1)
})
