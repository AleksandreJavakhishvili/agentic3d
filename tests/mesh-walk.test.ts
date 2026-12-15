import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics } from '../src/sdk.js'
import { replay } from '../src/game/session.js'
import { verifyOfflineWin } from './offline-win.js'
import course from '../examples/skywell.json' with { type: 'json' }
import demo from '../examples/replays/skywell.json' with { type: 'json' }
import lift from '../examples/lift-frame.json' with { type: 'json' }

for (const backend of ['native', 'rapier']) {
  const scene = { ...course, physics: { ...course.physics, backend } }
  test(backend + ' walks up one mesh and must jump over its opening', async (t) => {
    const frame = evaluate(scene)
    const world = await openPhysics(frame)
    t.after(() => world.free())
    for (let i = 1; i <= 30; i++) {
      world.moveCharacter('pip', { x: 1, y: 0 })
      world.step()
      // Height is set by the leading edge of the box on the ramp.
      const height = Math.min(8, Math.max(0, (i - 3) / 3))
      const [x, , z] = world.transforms().pip.slice(12, 15)
      assert.ok(Math.abs(x - (i - 50)) < 0.001)
      assert.ok(Math.abs(z - 5 - height) < 0.001)
      assert.equal(world.characters()!.pip.ground, 'deck')
    }
    const win = await replay(frame, demo.inputs)
    assert.equal(win.status, 'won')
    assert.equal(win.ticks, 89)
    assert.equal(win.characters!.pip.ground, 'deck')
    const fall = await replay(frame, [{ x: 1, y: 0, ticks: 120 }])
    assert.equal(fall.status, 'lost')
    assert.equal(fall.characters!.pip.ground, null)
  })
  test(backend + ' a rising mesh supports a rider and leaves the opening clear', async (t) => {
    const walker = { type: 'kinematic', shape: 'box', walk: { speed: 10 } }
    const w = await openPhysics(
      evaluate({
        ...lift,
        parts: {
          lift: lift.parts.lift,
          rider: { ...lift.parts.rider, shape: 'box', position: [4, 0, -2] },
          center: { ...lift.parts.center, shape: 'box', position: [0, 0, -2] },
        },
        physics: {
          ...lift.physics,
          backend,
          gravity: [0, 0, -100],
          bodies: { lift: lift.physics.bodies.lift, rider: walker, center: walker },
        },
      }),
    )
    t.after(() => w.free())
    for (let i = 0; i < 100; i++) w.step()
    assert.equal(w.characters()!.rider.ground, 'lift')
    assert.ok(Math.abs(w.transforms().rider[14] - 1) < 0.001)
    assert.equal(w.characters()!.center.ground, null)
    assert.ok(w.transforms().center[14] < -10)
  })
  test(backend + ' Skywell replay wins offline', { skip: !process.env.TEST_CHROME }, async (t) =>
    verifyOfflineWin(t, evaluate(scene), demo),
  )
}
