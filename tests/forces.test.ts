import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics, openStudio } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import example from '../examples/physics.json' with { type: 'json' }

const load = { target: 'ball', start: 11, end: 60, newtons: [2, 0, 0] }
function scene(backend: string, forces: unknown[] = [load]) {
  return {
    ...example,
    parts: {
      ball: { shape: 'sphere', material: 'brass', dimensions: [20, 20, 20], position: [0, 0, 0] },
    },
    physics: {
      backend,
      gravity: [0, 0, 0],
      dt: 0.01,
      forces,
      bodies: { ball: { type: 'dynamic', shape: 'sphere', mass: 2 } },
    },
  }
}
function close(x: number, y: number, eps = 0.001) {
  assert.ok(Math.abs(x - y) < eps, x + ' vs ' + y)
}
for (const backend of ['native', 'rapier']) {
  test(
    backend +
      ' scheduled load integrates acceleration, coasts after cutoff and survives sparse reporting',
    async () => {
      const frame = evaluate(scene(backend))
      const a = await simulate(frame, 100, 1, { observe: ['ball'] })
      const b = await simulate(frame, 100, 50, { observe: ['ball'] })
      assert.deepEqual(b.frames, [a.frames[0], a.frames[50], a.frames[100]])
      for (const s of a.frames) {
        const t = Math.max(0, Math.min(0.5, (s.step - 10) * 0.01))
        const coast = Math.max(0, (s.step - 60) * 0.01)
        close(
          s.motion!.ball.centerMm[0],
          500 * t * t + 1000 * t * coast,
          backend === 'native' ? 1e-8 : 0.5,
        )
        close(s.motion!.ball.velocityMmS[0], 1000 * t, 0.005)
        assert.deepEqual(
          s.appliedLoads,
          s.step >= 11 && s.step <= 60 ? { ball: { newtons: [2, 0, 0], torqueNmm: [0, 0, 0] } } : {},
        )
      }
    },
  )
  test(
    backend + ' local force couple follows body rotation and preserves linear momentum',
    async (t) => {
      const world = await openPhysics(evaluate(scene(backend, [])))
      t.after(() => world.free())
      for (const sign of [-1, 1])
        world.force({
          target: 'ball',
          space: 'local',
          newtons: [0, 0.08 * sign, 0],
          at: { local: [sign, 0, 0] },
          ticks: 100,
        })
      for (let i = 0; i < 100; i++) world.step()
      const m = world.motion('ball')
      // 160 kg mm²/s² applied for 1 s to a solid sphere, inertia 80 kg mm².
      close(m.spinRadS[2], 2)
      close(m.centerMm[1], 0)
      close(world.appliedLoads().ball.torqueNmm[2], 0.16)
      world.force({ target: 'ball', space: 'local', newtons: [1, 0, 0], ticks: 1 })
      world.step()
      close(world.appliedLoads().ball.newtons[0], Math.cos(1), 0.003)
      close(world.appliedLoads().ball.newtons[1], Math.sin(1), 0.003)
      world.step()
      assert.deepEqual(world.appliedLoads(), {})
      close(world.motion('ball').spinRadS[2], 2)
    },
  )
  test(backend + ' disable skips force ticks and reset does not extend the window', async (t) => {
    const world = await openPhysics(evaluate(scene(backend, [{ ...load, start: 1, end: 4 }])))
    t.after(() => world.free())
    world.step()
    world.enable('ball', false)
    world.step()
    assert.deepEqual(world.appliedLoads(), {})
    world.enable('ball', true)
    world.step()
    close(world.motion('ball').velocityMmS[0], 20)
    world.reset('ball')
    world.step()
    world.step()
    close(world.motion('ball').velocityMmS[0], 10)
  })
}
test('simulation override preserves the schedule and rejects invalid requests', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: 1,
    label: 'Loads',
    scene: evaluate(scene('native')).scene,
  })
  const args = { revision, steps: 60, observe: ['ball'] }
  const without = await studio.call('simulate', { ...args, forces: [] })
  assert.equal(without.frames.at(-1)!.motion!.ball.velocityMmS[0], 0)
  assert.equal((await studio.call('simulate', args)).frames.at(-1)!.motion!.ball.velocityMmS[0], 500)
  for (const delta of [{ end: 10 }, { start: 0 }, { target: 'absent' }, { space: 'bogus' }])
    assert.throws(() => evaluate(scene('native', [{ ...load, ...delta }])))
})
