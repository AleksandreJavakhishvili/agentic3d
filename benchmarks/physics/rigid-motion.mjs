// Isolate packet copying in Node. Both WASM cases run the same Rust code.
// Includes dispatch, excludes host-side body serialization and module startup.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fixedBatch, motionKernel, motionLayout } from '../../src/physics/rigid-runtime.ts'
import { rigidWasmFile } from '../../src/portable/files.ts'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const { properties, state } = motionLayout
for (const count of [1, 32, 256]) {
  const initial = new Float64Array(1 + count * (properties + state))
  initial[0] = 1 / 120
  for (let i = 0; i < count; i++) {
    initial.set([0.2, 0.3, 0.4], 1 + properties * i + 4)
    const at = 1 + count * properties + i * state
    initial[at] = 1
    initial.set([1, 2, 3, 0.1, 0.3, 0.5, 0, 0, 0, 1], at + 4)
  }
  const packet = initial.slice()
  const copy = motionKernel(wasm)
  const cases = [
    ['native', fixedBatch('motion_v1', initial.length)],
    ['copied', { packet, run: () => copy(packet) }],
    ['resident', fixedBatch('motion_v1', initial.length, wasm)],
  ]
  const times = cases.map(() => [])
  const ticks = Math.ceil(20000 / count)
  for (let trial = 0; trial < 12; trial++) {
    for (let i = 0; i < cases.length; i++) {
      const id = (trial + i) % cases.length
      const [, batch] = cases[id]
      batch.packet.set(initial)
      const start = performance.now()
      for (let tick = 0; tick < ticks; tick++) if (batch.run() !== 0) throw Error('Motion kernel failed')
      if (trial >= 3) times[id].push(((performance.now() - start) * 1000) / ticks)
    }
    for (const [, batch] of cases) assert.deepEqual(batch.packet, packet)
  }
  const medianMicroseconds = Object.fromEntries(
    cases.map(([name], i) => [name, times[i].sort((a, b) => a - b)[4]]),
  )
  console.log(JSON.stringify({ count, ticks, medianMicroseconds }))
}
