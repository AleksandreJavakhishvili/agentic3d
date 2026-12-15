import './isolated.js'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { rigidWasmFile } from '../src/portable/files.js'
import { variableBatch } from '../src/physics/rigid-runtime.js'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const velocities = 10 + 4 * 24
const motor = velocities + 12

// A one-kilogram carriage presses against a fixed wall. The sustained
// drive reads the opposing contact impulse as an acceleration over 1 s.
// At rest the motor and wall impulses must both equal gain * target.
function carriage(gain: number, friction = 0) {
  const p = new Float64Array(motor + 14)
  p.set([1, 1, 2, 1, 3, 0])
  for (let i = 0; i < 4; i++) {
    const at = 10 + 24 * i
    p.set([1, 2, 1, 0], at)
    p[at + 4 + Math.max(0, i - 1)] = i === 1 ? -1 : 1
    p[at + 23] = (i + 3) % 4
  }
  p[10 + 20] = 10
  p[10 + 24 + 20] = friction
  p[10 + 24 + 21] = 1
  p.set([0, 1, gain, gain, 1, 0, 10, 0, 0, 0, 0, 1, 1, -1], motor)
  return p
}
for (const module of [undefined, wasm]) {
  const name = module ? 'WASM' : 'native'
  test(name + ' iterates sustained motor load with a fixed wall on both matrix paths', () => {
    const batch = variableBatch('coupled_v1', module)
    for (const friction of [0, 0.4]) {
      const input = carriage(0.1, friction)
      if (friction) input[velocities + 1] = 1
      batch.resize(input.length).set(input)
      assert.equal(batch.run(), 1)
      const p = batch.packet
      assert.ok(p[9] > 1 && p[9] <= 12)
      assert.ok(p[friction ? 7 : 6] > 0)
      assert.ok(Math.abs(p[velocities]) < 1e-10)
      assert.ok(Math.abs(p[10 + 24 + 22] - 0.1) < 1e-9)
      assert.ok(Math.abs(p[motor + 7] - 0.1) < 1e-9)
      assert.ok(Math.abs(p[motor + 9] + 0.1) < 1e-9)
      if (friction) assert.ok(Math.abs(p[velocities + 1] - 0.96) < 1e-9)
    }
  })
  test(name + ' exhausted drive trials leave body, contact and motor evidence unchanged', () => {
    const batch = variableBatch('coupled_v1', module)
    const input = carriage(1, 0.4)
    input[velocities + 1] = 1
    batch.resize(input.length).set(input)
    assert.equal(batch.run(), 0)
    assert.equal(batch.packet[9], 12)
    assert.deepEqual(batch.packet.slice(10), input.slice(10))
  })
}

test('automatic friction layout agrees with the supplied layout for accepted and rejected drives', () => {
  for (const module of [undefined, wasm]) {
    const old = variableBatch('coupled_v1', module)
    const current = variableBatch('coupled_v2', module)
    for (const gain of [0.1, 1])
      for (const mu of [0, 0.4]) {
        const p = carriage(gain, mu)
        p[velocities + 1] = 1
        old.resize(p.length).set(p)
        p[4] = 0
        for (let i = 0; i < 4; i++) p[10 + 24 * i + 23] = 0
        current.resize(p.length).set(p)
        assert.equal(current.run(), old.run())
        const expected = old.packet.slice()
        expected[4] = 0
        for (let i = 0; i < 4; i++) expected[10 + 24 * i + 23] = 0
        assert.deepEqual(current.packet, expected)
      }
  }
})

test('automatic layout rejects mismatched tangent bodies and reports budget exhaustion atomically', () => {
  for (const module of [undefined, wasm]) {
    const batch = variableBatch('coupled_v2', module)
    const count = 25
    const p = new Float64Array(10 + count * 72 + 12)
    p.set([0, count, 2, 1, 1])
    for (let i = 0; i < count * 3; i++) {
      const at = 10 + 24 * i
      p.set([1, 2, 1, 1], at)
      p[at + 4 + (i % 3)] = 1
      if (i % 3 === 0) p.set([0, 0.5, 1, 0.1], at + 19)
    }
    p[p.length - 12] = -1
    batch.resize(p.length).set(p)
    assert.equal(batch.run(), 0)
    assert.equal(batch.packet[8], 1)
    assert.deepEqual(batch.packet.slice(10), p.slice(10))
    p[10 + 24 + 2] = 0
    batch.packet.set(p)
    assert.equal(batch.run(), -1)
    assert.deepEqual(batch.packet, p)
  }
})

test('both bindings remap the last moving body into the shared border and conserve momentum', () => {
  const leaves = 32
  const state = 10 + 72 * leaves
  const initial = new Float64Array(state + 6 * (leaves + 1))
  initial.set([0, leaves, leaves + 1, 1, 1])
  for (let i = 0; i < leaves; i++) {
    for (let j = 0; j < 3; j++) {
      const at = 10 + 72 * i + 24 * j
      initial.set([i + 1, leaves + 1, 1, 1], at)
      initial[at + 4 + j] = 1
      if (!j) initial.set([0, 0.5, 0.5], at + 19)
    }
    initial.set([-33, 1], state + 6 * i)
  }
  const results = [undefined, wasm].map((module) => {
    const batch = variableBatch('coupled_v2', module)
    batch.resize(initial.length).set(initial)
    assert.equal(batch.run(), 1)
    const out = batch.packet
    assert.ok(out[7] > 0 && out[7] < 40 * 3 * leaves)
    assert.equal(out[8], 0)
    for (let i = 0; i <= leaves; i++) {
      assert.ok(Math.abs(out[state + 6 * i] + 32) < 1e-10)
      assert.ok(Math.abs(out[state + 6 * i + 1] - 32 / 33) < 1e-10)
    }
    return out
  })
  assert.deepEqual(results[0], results[1])
})
