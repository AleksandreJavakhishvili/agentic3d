import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics } from '../src/sdk.js'
import { traceGame } from '../src/game/trace.js'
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

// One animated mesh has two independently walkable levels. The lower
// rider starts directly below the upper deck, not beside its footprint.
function doubleDeck(backend: string, tilt = 0, spacing = 6) {
  const walker = { type: 'kinematic', shape: 'box', walk: { speed: 10, jumpSpeed: 30 } }
  const deck = [-6, -5, 6, -5, 6, 5, -6, 5]
  const positions = [-3, 3].flatMap((z) => deck.flatMap((v, i) => (i % 2 ? [v, z] : [v])))
  const tracks = [...lift.animation.tracks]
  if (tilt)
    tracks.push({
      target: 'parts.lift.rotation',
      keys: [
        { time: 0, value: [0, 0, 0] },
        { time: 1, value: [0, tilt, 0] },
      ],
    })
  return evaluate({
    ...lift,
    animation: { duration: 1, tracks },
    assets: { frame: { positions, indices: [4, 5, 6, 4, 6, 7, 0, 1, 2, 0, 2, 3] } },
    parts: {
      lift: { ...lift.parts.lift, dimensions: [12, 10, spacing] },
      lower: { ...lift.parts.rider, shape: 'box', position: [-2, 0, -2 - spacing / 2] },
      upper: { ...lift.parts.center, shape: 'box', position: [2, 0, -2 + spacing / 2] },
    },
    physics: {
      ...lift.physics,
      backend,
      gravity: [0, 0, -100],
      bodies: { lift: lift.physics.bodies.lift, lower: walker, upper: walker },
    },
  })
}
for (const backend of ['native', 'rapier']) {
  for (const tilt of [0, 20])
    test(backend + ' keeps both riders on their own mesh decks at pitch ' + tilt, async (t) => {
      const world = await openPhysics(doubleDeck(backend, tilt))
      t.after(() => world.free())
      for (let tick = 1; tick <= 150; tick++) {
        world.step()
        const angle = (tick * 0.005 * tilt * Math.PI) / 180
        const transforms = world.transforms()
        for (const [name, level] of [
          ['lower', -3],
          ['upper', 3],
        ] as const) {
          const x = transforms[name][12]
          const expected = -3 + tick * 0.03 + level / Math.cos(angle) - (x - 1) * Math.tan(angle) + 1
          const z = transforms[name][14]
          assert.ok(Math.abs(z - expected) < 0.001, name + ' at ' + tick + ': ' + z + ' vs ' + expected)
          const rider = world.characters()![name]
          assert.equal(rider.ground, 'lift')
          assert.ok((level < 0 ? [2, 3] : [0, 1]).includes(rider.groundTriangle!))
        }
      }
    })

  test(backend + ' jump clears support identity and lands beneath the other deck', async (t) => {
    const world = await openPhysics(doubleDeck(backend))
    t.after(() => world.free())
    world.step()
    world.moveCharacter('lower', { x: 0, y: 0, jump: true })
    world.step()
    assert.equal(world.characters()!.lower.groundTriangle, undefined)
    for (let i = 0; i < 130; i++) world.step()
    assert.ok([2, 3].includes(world.characters()!.lower.groundTriangle!))
  })
  test(
    backend + ' detects a tilted ceiling on the same platform before it clips the rider',
    async (t) => {
      const world = await openPhysics(doubleDeck(backend, 20, 2.1))
      t.after(() => world.free())
      // The span of the upright 2 mm box along the deck normal grows
      // from 2 mm to 2.1 mm just before 3 degrees of pitch.
      for (let i = 0; i < 29; i++) world.step()
      assert.throws(() => world.step(), /trapped above lift/)
    },
  )
}

test('Skywell replay reports deck faces on the ramp and after landing', async () => {
  const frame = evaluate(course)
  const { samples } = await traceGame(frame, { ...demo, offset: 0, limit: 100, stride: 1 })
  assert.equal(samples[0].characters!.pip.groundTriangle, undefined)
  assert.ok([2, 3].includes(samples[15].characters!.pip.groundTriangle!))
  assert.equal(samples[37].characters!.pip.groundTriangle, undefined)
  assert.ok([10, 11].includes(samples.at(-1)!.characters!.pip.groundTriangle!))
})
