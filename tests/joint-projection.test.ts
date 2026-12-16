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

// Two center-mounted ball joints share a dynamic middle body. Supplying
// drift-start rows lets the first sixteen passes repair velocity as well.
const body = 8,
  stride = 38,
  joint = body + 3 * stride,
  mount = 154
function chain(dt = 0.25) {
  const p = new Float64Array(joint + 2 * mount)
  p.set([3, 2, dt])
  for (let i = 0; i < 3; i++) {
    const at = body + i * stride
    p.set([1, 1, 1], at + 4)
    p[at + 22] = p[at + 29] = p[at + 36] = 1
    p[at + 23] = 2 * i
  }
  for (let i = 0; i < 2; i++) {
    const at = joint + i * mount
    p.set([0, i, i + 1, 0], at)
    p[at + 13] = p[at + 20] = 1
    p[at + 21] = 3
    p.set(fixture(dt).subarray(42), at + 22)
  }
  return p
}
function sweep(
  input: Float64Array,
  status: number,
  kernel: 'projection_v1' | 'projection_v2' = 'projection_v1',
) {
  const results = [undefined, wasm].map((module) => {
    const batch = fixedBatch(kernel, input.length, module)
    batch.packet.set(input)
    assert.equal(batch.run(), status)
    return batch.packet.slice()
  })
  assert.deepEqual(results[0], results[1])
  return results[0]
}
test('projection resumes at coupled refinement boundaries and conserves momentum', () => {
  const drift = sweep(chain(), 1)
  assert.equal(drift[3], 4)
  const pose = sweep(drift, 2)
  assert.equal(pose[3], 16)
  const settled = sweep(pose, 0)
  assert.ok(settled[3] > 16 && settled[3] < 24)
  assert.equal(settled[4], 0)
  let momentum = 0
  for (let i = 0; i < 3; i++) {
    const at = body + i * stride
    assert.ok(Math.abs(settled[at + 23] - 2) < 1e-10)
    assert.equal(settled[at + 30], pose[at + 30])
    momentum += settled[at + 30]
  }
  assert.equal(momentum, 0)
})
test('inherited gaps, fast spin and disabled mounts suppress repeated drift', () => {
  for (const index of [joint + 21, body + 37]) {
    const p = chain()
    p[index] = index === joint + 21 ? 0 : 1
    const pose = sweep(p, 2)
    assert.equal(pose[6], 0)
    assert.equal(pose[3], 16)
    if (index === joint + 21) assert.equal(pose[body + 30], 0)
  }
  const p = chain()
  p[body + 36] = 0
  const settled = sweep(p, 0)
  assert.equal(settled[body + 23], 0)
  assert.equal(settled[body + stride + 23], 3)
  assert.equal(settled[body + 2 * stride + 23], 3)
  assert.equal(settled[6], 0)
})
test('opposing fixed anchors hit the cap without converting gaps into momentum', () => {
  const p = chain(0)
  p[body + 22] = p[body + 2 * stride + 22] = 0
  const result = sweep(sweep(p, 2), 0)
  assert.equal(result[3], 24)
  assert.equal(result[4], 1)
  assert.equal(result[body + stride + 30], 0)
})
test('projection checks packet layout and invalid endpoint ids', () => {
  const p = chain()
  sweep(p.slice(1), -1)
  for (const [at, value] of [
    [3, 8],
    [joint + 2, 0],
    [joint + 1, 3],
    [joint + 3, 2],
    [body + 37, NaN],
  ]) {
    const copy = p.slice()
    copy[at] = value
    sweep(copy, -1)
  }
})

test('batched stops use the current hinge twist or slider travel without velocity kicks', () => {
  for (const kind of [2, 3]) {
    const p = chain(0)
    // Keep the first endpoint fixed and disable the second mount.
    p[body + 22] = 0
    p[body + 2 * stride + 36] = 0
    p[joint] = kind
    p.set([1, -0.25, 0.25], joint + 4)
    const moving = body + stride
    if (kind === 2) {
      p[moving + 23] = 0
      p[moving + 26] = Math.sin(0.4)
      p[moving + 29] = Math.cos(0.4)
    }
    const result = sweep(p, 0)
    const travel =
      kind === 2 ? 2 * Math.atan2(result[moving + 26], result[moving + 29]) : result[moving + 23]
    assert.ok(Math.abs(travel - 0.25) < 1e-12)
    assert.deepEqual(result.slice(moving + 30, moving + 36), new Float64Array(6))
  }
})

function coupledChain(dt: number) {
  const input = chain(dt)
  const p = new Float64Array(input.length + 4 * 3 + 6)
  p.set(input)
  for (let i = 0; i < 3; i++) p[input.length + i * 4 + 3] = 1
  return p
}
test('one Rust call repairs coupled chains with or without physical drift', () => {
  for (const dt of [0, 0.25]) {
    const result = sweep(coupledChain(dt), 0, 'projection_v2')
    const counters = result.slice(-6)
    assert.deepEqual(Array.from(counters.slice(0, 3)), dt ? [1, 0, 0] : [0, 1, 0])
    assert.ok(counters[3] > 0)
    assert.equal(result[4], 0)
    for (let i = 0; i < 3; i++) {
      const at = body + i * stride
      assert.ok(Math.abs(result[at + 23] - 2) < 1e-12)
      assert.ok(Math.abs(result[at + 30] - (dt ? (2 - 2 * i) / dt : 0)) < 1e-12)
    }
  }
})
test('rejected coupled solve leaves sequential poses intact and reports the fallback', () => {
  const p = coupledChain(0)
  p[body + 22] = p[body + 2 * stride + 22] = 0
  const result = sweep(p, 0, 'projection_v2')
  const v1 = p.slice(0, -18)
  const sequential = sweep(sweep(v1, 2), 0)
  assert.deepEqual(result.slice(0, v1.length), sequential)
  assert.deepEqual(Array.from(result.slice(-6, -3)), [0, 0, 1])
})
test('disabled and disconnected endpoints cannot produce spurious coupled corrections', () => {
  const p = coupledChain(0.25)
  p[body + 36] = 0
  const result = sweep(p, 0, 'projection_v2')
  assert.deepEqual(Array.from(result.slice(-6)), [0, 0, 0, 0, 0, 0])
  assert.equal(result[body + 23], 0)
  assert.equal(result[body + stride + 23], 3)
})
test('v2 requires a complete clock start, initial orientations and counter storage', () => {
  const p = coupledChain(0.1)
  sweep(p.slice(0, -1), -1, 'projection_v2')
  for (const [at, value] of [
    [3, 4],
    [p.length - 15, 0],
    [p.length - 12, NaN],
  ]) {
    const invalid = p.slice()
    invalid[at] = value
    sweep(invalid, -1, 'projection_v2')
  }
})
