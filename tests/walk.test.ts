import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openPhysics, openStudio, type WalkInput } from '../src/sdk.js'
import { verifyOfflineWin } from './offline-win.js'
import { replay } from '../src/game/session.js'
import game from '../examples/beacon-steps.json' with { type: 'json' }
import demo from '../examples/replays/beacon-steps.json' with { type: 'json' }
import example from '../examples/physics.json' with { type: 'json' }

function box(position: number[], dimensions: number[], rotation = [0, 0, 0]) {
  return { shape: 'box', material: 'slate', position, dimensions, rotation }
}
const stair = box([10, 0, 1], [20, 24, 2])
const ceiling = box([0, 0, 10], [50, 24, 2])
function ramp(degrees: number) {
  const a = (degrees * Math.PI) / 180
  return box(
    [10 * Math.cos(a) + Math.sin(a), 0, 10 * Math.sin(a) - Math.cos(a)],
    [20, 24, 2],
    [0, -degrees, 0],
  )
}
function scene(
  backend: string,
  solids: Record<string, ReturnType<typeof box>>,
  walk = {},
  substeps = 1,
) {
  const ground = { floor: box([0, 0, -1], [100, 50, 2]), ...solids }
  return {
    ...example,
    parts: {
      ...ground,
      player: { ...box([-10, 0, 4], [4, 4, 8]), shape: 'cylinder', material: 'brass' },
    },
    physics: {
      backend,
      gravity: [0, 0, -1000],
      dt: 0.01,
      substeps,
      bodies: {
        ...Object.fromEntries(
          Object.keys(ground).map((name) => [name, { type: 'fixed', shape: 'box' }]),
        ),
        player: {
          type: 'kinematic',
          shape: 'cylinder',
          walk: { speed: 100, stepHeight: 2, snapDistance: 2, jumpSpeed: 100, ...walk },
        },
      },
    },
  }
}
type World = Awaited<ReturnType<typeof openPhysics>>
function run(w: World, ticks: number, input?: WalkInput) {
  for (let i = 0; i < ticks; i++) {
    if (input) w.moveCharacter('player', input)
    w.step()
  }
  return w.transforms().player.slice(12, 15)
}
function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.002, actual + ' vs ' + expected)
}
const right = { x: 1, y: 0 }
const left = { x: -1, y: 0 }
for (const backend of ['native', 'rapier']) {
  test(backend + ' walks up a stair and snaps down, including substeps and reset', async (t) => {
    const w = await openPhysics(evaluate(scene(backend, { stair }, {}, 4)))
    t.after(() => w.free())
    const end = run(w, 9, right)
    near(end[0], -1)
    near(end[2], 6)
    assert.ok(w.characters()!.player.stepped)
    assert.equal(w.characters()!.player.ground, 'stair')
    near(run(w, 1)[0], -1)
    near(run(w, 2, left)[2], 4)
    assert.equal(w.characters()!.player.ground, 'floor')
    w.moveCharacter('player', right)
    w.reset('player')
    near(run(w, 1)[0], -10)
    assert.throws(() => w.moveCharacter('floor', right), /walking character/)
    assert.throws(() => w.moveCharacter('player', { x: 2, y: 0 }))
  })
  test(backend + ' denies high steps and insufficient headroom, slides along a wall', async (t) => {
    for (const [solids, stepHeight] of [
      [{ stair }, 1],
      [{ stair, ceiling }, 2],
    ] as const) {
      const w = await openPhysics(evaluate(scene(backend, solids, { stepHeight })))
      t.after(() => w.free())
      const end = run(w, 13, { x: 1, y: 1 })
      near(end[0], -2)
      near(end[1], 13 / Math.SQRT2)
      near(end[2], 4)
      assert.ok(w.characters()!.player.blocked)
    }
  })
  test(backend + ' follows a walkable slope in both directions and rejects a steep ramp', async (t) => {
    for (const angle of [20, 60]) {
      const w = await openPhysics(evaluate(scene(backend, { ramp: ramp(angle) })))
      t.after(() => w.free())
      const [x, , z] = run(w, 18, right)
      if (angle === 20) {
        near(x, 8)
        near(z, 4 + 10 * Math.tan(Math.PI / 9))
        assert.equal(w.characters()!.player.ground, 'ramp')
        const back = run(w, 18, left)
        near(back[0], -10)
        near(back[2], 4)
      } else {
        near(x, -2)
        near(z, 4)
      }
    }
  })
  test(backend + ' falls across a large drop and cancels upward speed at a ceiling', async (t) => {
    const w = await openPhysics(evaluate(scene(backend, { stair }, { snapDistance: 1 })))
    t.after(() => w.free())
    run(w, 10, right)
    const end = run(w, 3, left)
    near(end[2], 5.9)
    assert.equal(w.characters()!.player.grounded, false)
    near(run(w, 10)[2], 4)
    const low = await openPhysics(evaluate(scene(backend, { ceiling })))
    t.after(() => low.free())
    run(low, 1, { x: 0, y: 0, jump: true })
    near(run(low, 1)[2], 5)
    assert.equal(low.characters()!.player.verticalSpeed, 0)
    near(run(low, 6)[2], 4)
  })
}
for (const backend of ['native', 'rapier']) {
  test(backend + ' Beacon Steps needs one timed jump, sustained input cannot repeat it', async (t) => {
    const frame = evaluate({ ...game, physics: { ...game.physics, backend } })
    const win = await replay(frame, demo.inputs)
    assert.equal(win.status, 'won')
    assert.equal(win.ticks, 117)
    assert.equal(win.characters!.pip.ground, 'ramp')
    const loss = await replay(frame, [{ x: 1, y: 0, ticks: 150 }])
    assert.equal(loss.status, 'lost')
    assert.equal(loss.ticks, 89)
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      scene: frame.scene,
      label: 'Beacon Steps',
    })
    const trace = await studio.call('trace_game', { revision, ...demo, observe: ['pip'], stride: 1 })
    assert.equal(trace.samples[58].characters!.pip.grounded, false)
    assert.ok(trace.samples[58].characters!.pip.verticalSpeed > 0)
    assert.equal(trace.samples.filter((f) => f.characters!.pip.stepped).length, 3)
    assert.equal(trace.samples.at(-1)?.status, 'won')
    assert.equal(
      trace.samples.filter(
        (f, i) =>
          f.characters!.pip.verticalSpeed > 0 &&
          (trace.samples[i - 1]?.characters!.pip.verticalSpeed ?? 0) <= 0,
      ).length,
      1,
    )
  })
}
test(
  'Beacon Steps runs offline with the walking controller',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    await verifyOfflineWin(t, evaluate(game), demo)
  },
)
test('walking rejects competing pose drivers, invalid gravity and sensor bodies', () => {
  const s = scene('native', {})
  assert.throws(() => evaluate({ ...s, physics: { ...s.physics, gravity: [0, 0, 0] } }), /gravity/)
  assert.throws(
    () =>
      evaluate({
        ...s,
        physics: {
          ...s.physics,
          bodies: { ...s.physics.bodies, player: { ...s.physics.bodies.player, sensor: true } },
        },
      }),
    /solid body/,
  )
  assert.throws(
    () =>
      evaluate({
        ...s,
        animation: {
          duration: 1,
          tracks: [
            {
              target: 'parts.player.position',
              keys: [
                { time: 0, value: [1, 0, 0] },
                { time: 1, value: [3, 0, 0] },
              ],
            },
          ],
        },
      }),
    /animation/,
  )
})

for (const backend of ['native', 'rapier']) {
  test(backend + ' follows a translating lift and releases it on jump', async (t) => {
    const s = scene(backend, {}, {}, 2)
    const frame = evaluate({
      ...s,
      physics: {
        ...s.physics,
        bodies: { ...s.physics.bodies, floor: { type: 'kinematic', shape: 'box' } },
      },
      animation: {
        duration: 1,
        tracks: [
          {
            target: 'parts.floor.position',
            keys: [
              { time: 0, value: [0, 0, -1] },
              { time: 1, value: [20, 0, 29] },
            ],
          },
        ],
      },
    })
    const w = await openPhysics(frame)
    t.after(() => w.free())
    const [x, , z] = run(w, 20)
    near(x, -6)
    near(z, 10)
    assert.equal(w.characters()!.player.ground, 'floor')
    const jump = run(w, 1, { x: 0, y: 0, jump: true })
    near(jump[0], -6)
    assert.equal(w.characters()!.player.grounded, false)
  })
  test(backend + ' characters meeting head on stop without overlapping', async (t) => {
    const s = scene(backend, {})
    const w = await openPhysics(
      evaluate({
        ...s,
        parts: { ...s.parts, other: { ...s.parts.player, position: [-3, 0, 4] } },
        physics: { ...s.physics, bodies: { ...s.physics.bodies, other: s.physics.bodies.player } },
      }),
    )
    t.after(() => w.free())
    for (let i = 0; i < 10; i++) {
      w.moveCharacter('player', right)
      w.moveCharacter('other', left)
      w.step()
    }
    const poses = w.transforms()
    near(poses.other[12] - poses.player[12], 4)
  })
}

for (const backend of ['native', 'rapier']) {
  test(backend + ' gravity slides an airborne walker down a slope above the limit', async (t) => {
    const s = scene(backend, { ramp: ramp(60) })
    const frame = evaluate({
      ...s,
      parts: { ...s.parts, player: { ...s.parts.player, position: [5, 0, 20] } },
    })
    const w = await openPhysics(frame)
    t.after(() => w.free())
    const [x, , z] = run(w, 45)
    assert.ok(x < 0, 'expected downhill travel, x=' + x)
    near(z, 4)
    assert.equal(w.characters()!.player.ground, 'floor')
  })
}
