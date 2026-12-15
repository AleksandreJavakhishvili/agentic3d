import './isolated.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { variableBatch, fixedBatch } from '../src/physics/rigid-runtime.js'
import { rigidWasmFile } from '../src/portable/files.js'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
function parallel(n: number) {
  const loads = 6 + 24 * n
  const p = new Float64Array(loads + n + 12)
  p.set([n, 2, 2])
  for (let i = 0; i < n; i++) {
    const at = 6 + 24 * i
    p.set([1, 2, 1, 0, 1], at)
    p.set([10, 30, 0.5, 1, 1], at + 19)
  }
  p[loads + n + 6] = 0.25
  return p
}

for (const n of [1, 3, 128])
  test('spring law with moving support and ' + n + ' parallel axes', () => {
    const input = parallel(n)
    const loads = 6 + 24 * n
    // Equal impulses J satisfy J = 30 - 10 * (nJ - 0.25 + 0.5).
    const impulse = 27.5 / (1 + 10 * n)
    const results = [undefined, wasm].map((module) => {
      const batch = variableBatch('normal_v3', module)
      batch.resize(input.length).set(input)
      assert.equal(batch.run(), 1)
      const out = batch.packet
      assert.deepEqual([...out.slice(3, 6)], [Number(n === 3), Number(n === 128), 0])
      for (let i = 0; i < n; i++) assert.ok(Math.abs(out[loads + i] - impulse) < 1e-10)
      assert.ok(Math.abs(out[loads + n] - n * impulse) < 1e-10)
      assert.equal(out[loads + n + 6], 0.25)
      return out
    })
    assert.deepEqual(results[0], results[1])
  })

test('explicit kicks stay in predicted motion but do not enter the compliant solve', () => {
  for (const module of [undefined, wasm]) {
    const input = parallel(4)
    input.set([0, 1, 0, 1, 1], 6 + 19)
    const batch = variableBatch('normal_v3', module)
    batch.resize(input.length).set(input)
    assert.equal(batch.run(), 1)
    const out = batch.packet,
      loads = 6 + 4 * 24
    assert.equal(out[3], 1)
    assert.equal(out[loads], 1)
    for (let i = 1; i <= 3; i++) assert.ok(Math.abs(out[loads + i] - 17.5 / 31) < 1e-10)
  }
})

test('invalid endpoints, negative gain and partial packets cannot publish loads', () => {
  for (const module of [undefined, wasm]) {
    const batch = variableBatch('normal_v3', module)
    for (const [at, value] of [
      [6, 0],
      [6, 2],
      [7, 3],
      [25, -1],
      [29, 0],
      [28, 0.5],
    ]) {
      const p = parallel(3)
      p[at] = value
      batch.resize(p.length).set(p)
      assert.equal(batch.run(), -1)
      assert.deepEqual(batch.packet, p)
    }
    const short = parallel(3).slice(0, -1)
    batch.resize(short.length).set(short)
    assert.equal(batch.run(), -1)
    assert.deepEqual(batch.packet, short)
  }
})

const bodyA = 11,
  bodyB = bodyA + 53,
  link = bodyB + 53
function assemblyPacket() {
  const p = new Float64Array(link + 37)
  p.set([2, 1, 0.1, 2, 0, 0, 1e-10])
  p.set([0.25, 0.25, 0.25], bodyA + 4)
  p[bodyA + 22] = 0.5
  p[bodyA + 26] = 1
  p[bodyA + 36] = 4
  p[bodyA + 41] = 8
  p[bodyB + 26] = 1
  p.set([5, 2, 0], bodyB + 27)
  p[bodyB + 42] = 1
  p.set([1, 5.1, 2, 0], bodyB + 49)
  p.set([0, 1, 0, 2, 0, 0, 0, 0, 2, 10, 4, 0, 0, 1], link)
  return p
}

test('spring assembly predicts gravity, force, torque and a moving anchor before applying the coupled kick', () => {
  const outputs = [undefined, wasm].map((module) => {
    const source = assemblyPacket()
    const batch = fixedBatch('spring_v1', source.length, module)
    batch.packet.set(source)
    batch.packet[10] = 1
    assert.equal(batch.run(), 0)
    assert.equal(batch.packet[7], 45)
    batch.packet[7] = batch.packet[10] = 0
    assert.deepEqual(batch.packet, source)
    assert.equal(batch.run(), 0)
    const p = batch.packet
    // Free closing speed = .2 - 2(.1) - 1. Effective inverse mass = .5 + 4(.25).
    // J = 3 - .5(-1 + 1.5J), giving J = 2 kg mm/s.
    const near = (actual: number, expected: number) =>
      assert.ok(Math.abs(actual - expected) < 1e-12, actual + ' vs ' + expected)
    assert.deepEqual([...p.slice(link + 14, link + 20)], [0, 2, 0, 5, 2, 0])
    near(p[bodyA + 30], 1.2)
    near(p[bodyA + 35], -0.9)
    near(p[link + 20], 2)
    near(p[link + 23], 20)
    near(p[link + 26], 2)
    near(p[link + 27], 2)
    near(p[link + 28], 0)
    const result = p.slice()
    p[link + 13] = 0
    assert.equal(batch.run(), 0)
    assert.ok(batch.packet.slice(link + 14).every((v) => v === 0))
    return result
  })
  assert.deepEqual(outputs[0], outputs[1])
})
test('spring assembly rejects invalid and truncated links without publishing partial velocities', () => {
  for (const module of [undefined, wasm]) {
    const p = assemblyPacket()
    const batch = fixedBatch('spring_v1', p.length, module)
    for (const [at, value] of [
      [2, 0],
      [link + 1, 0],
      [link + 1, 2],
      [link + 9, -1],
      [link + 11, 1],
      [bodyA + 22, -1],
      [bodyB + 27, Infinity],
      [link + 13, 0.5],
    ]) {
      batch.packet.set(p)
      batch.packet[at] = value
      const original = batch.packet.slice()
      assert.equal(batch.run(), -1)
      assert.deepEqual(batch.packet, original)
    }
    const short = fixedBatch('spring_v1', p.length - 1, module)
    short.packet.set(p.subarray(0, -1))
    assert.equal(short.run(), -1)
    assert.deepEqual(short.packet, p.slice(0, -1))
  }
})
