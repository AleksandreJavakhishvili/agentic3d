import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import R from '@dimforge/rapier3d-compat'
import { range } from '../examples/crash-sim.js'
import { crushZone } from '../src/physics/crush.js'
import { rigidWasmFile } from '../src/portable/files.js'
test('successive dents stay local, saturate and agree on host and WASM', () => {
  function run(module?: WebAssembly.Module) {
    const zone = crushZone(
      new Float32Array([0, 0, 0, 3, 0, 0]),
      { yieldNewtons: 100, hardeningNPerM: 0, limitM: 1, radiusM: 1, fraction: 1 },
      module,
    )
    const dent = (j: number, x: number) => zone.impact(j, 2, [x, 0, 0], [0, -1, 0])
    assert.throws(() => dent(-1, 0))
    const first = dent(10, 0)
    assert.equal(first.depth, 0.25)
    const second = dent(30, 3)
    assert.equal(second.work, 75)
    assert.equal(second.depth, 1)
    assert.deepEqual([...second.positions], [0, -0.25, 0, 3, -0.75, 0])
    assert.equal(dent(5, 0).work, 0)
    return [first, second]
  }
  assert.deepEqual(run(), run(new WebAssembly.Module(readFileSync(rigidWasmFile))))
})
test('Range 72 distinguishes rigid stops from moving blocks and detects offset hits', async () => {
  await R.init()
  const wheels = [-1, 1].flatMap((a) =>
    [-1, 1].map((b) => ({ x: a * 0.768, y: b * 1.3, radius: 0.336, steer: b > 0 })),
  )
  function run(lane: number) {
    const sim = range(wheels, lane)
    try {
      let peak = sim.step(0, 0, false)
      for (let i = 0; i < 570; i++) {
        const hit = sim.step(1, 0, false)
        if (hit.impulse > peak.impulse) peak = hit
      }
      return peak
    } finally {
      sim.world.free()
    }
  }
  const wall = run(0),
    blocks = run(1),
    post = run(2)
  assert.ok(wall.impulse > 40000 && blocks.impulse > 1000 && blocks.impulse < wall.impulse)
  assert.ok(post.post && post.x > 0 && !wall.post)
  assert.deepEqual(run(1), blocks)
})
