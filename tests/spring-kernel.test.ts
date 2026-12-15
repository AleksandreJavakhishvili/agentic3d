import './isolated.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { variableBatch } from '../src/physics/rigid-runtime.js'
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
