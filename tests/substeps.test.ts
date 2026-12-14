import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate } from '../src/scene.js'
import { simulate } from '../src/physics.js'
import { pickPlace } from '../examples/pick-place.js'
import example from '../examples/physics.json' with { type: 'json' }

for (const backend of ['native', 'rapier'] as const) {
  test(backend + ' couples springs at 240 Hz while preserving a 120 Hz clock', async () => {
    const scene = pickPlace(backend, 0.8, 120)
    scene.physics!.substeps = 2
    const options = { observe: ['block'] }
    const coarse = await simulate(evaluate(scene), 168, 12, options)
    const fine = await simulate(evaluate(pickPlace(backend)), 336, 1, options)
    assert.equal(coarse.dt, 1 / 120)
    for (const f of coarse.frames.slice(1)) {
      const i = f.step * 2
      assert.deepEqual(f.motion, fine.frames[i].motion)
      const mean = (fine.frames[i].springLoads!.left0 + fine.frames[i - 1].springLoads!.left0) / 2
      assert.ok(Math.abs(mean - f.springLoads!.left0) < 1e-6)
    }
    assert.ok(Math.abs(coarse.frames[10].motion!.block.centerMm[2] - 54) < 0.25)
  })
  test(backend + ' schedules one impulse and holds the load over the authored tick', async () => {
    const frame = evaluate({
      ...example,
      physics: {
        backend,
        dt: 0.01,
        substeps: 4,
        gravity: [0, 0, 0],
        bodies: { marble: { type: 'dynamic', shape: 'sphere', mass: 1 } },
        impulses: [{ target: 'marble', vector: [10, 0, 0], step: 2 }],
        forces: [{ target: 'marble', newtons: [1, 0, 0], start: 2, end: 2 }],
      },
    })
    const { frames } = await simulate(frame, 3, 1, { observe: ['marble'] })
    for (const [i, v] of [0, 0, 20, 20].entries())
      assert.ok(Math.abs(frames[i].motion!.marble.velocityMmS[0] - v) < 0.001)
  })
}
test('a brief contact within a subdivided tick reports its first impact in outer time', async () => {
  const frame = evaluate({
    ...example,
    physics: { ...example.physics, backend: 'native', dt: 1 / 30, substeps: 8 },
  })
  const result = await simulate(frame, 8, 1, {
    impact: true,
    stop: { kind: 'contact', phase: 'begin', pair: ['marble', 'tray'] },
  })
  const time = Math.sqrt(88 / 9810)
  assert.equal(result.frames.at(-1)!.step, 3)
  assert.ok(Math.abs(result.impact!.seconds - time) < 1e-6)
  assert.ok(Math.abs(result.impact!.fraction - (time * 30 - 2)) < 1e-5)
})
test('subdivision work is bounded', () => {
  for (const substeps of [0, 1.1, 9])
    assert.throws(() => evaluate({ ...example, physics: { ...example.physics, substeps } }))
})
