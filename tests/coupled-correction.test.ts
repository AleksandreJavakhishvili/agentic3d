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
