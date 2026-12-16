import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openPhysics, openStudio, patchSchema, type WalkInput } from '../src/sdk.js'
import { verifyOfflinePlayback, verifyOfflineWin } from './offline-win.js'
import { replay } from '../src/game/session.js'
import tilt from '../examples/patches/tide-dial-tilt.json' with { type: 'json' }
import tide from '../examples/tide-dial.json' with { type: 'json' }
import ride from '../examples/replays/tide-dial.json' with { type: 'json' }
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
    near(end[2], 6 - 0.5 * 1000 * 0.01 ** 2)
    assert.equal(w.characters()!.player.grounded, false)
    near(run(w, 10)[2], 4)
  })
  test(backend + ' spends the rest of the substep falling after a ceiling impact', async (t) => {
    // A 1 mm gap, takeoff at 100 mm/s and gravity of -1000 mm/s².
    const hitTime = (100 - Math.sqrt(100 ** 2 - 2 * 1000)) / 1000
    const landing = Math.ceil((hitTime + Math.sqrt(2 / 1000)) / 0.01)
    for (const substeps of [1, 2, 4, 8]) {
      const low = await openPhysics(evaluate(scene(backend, { ceiling }, {}, substeps)), {
        supportWatches: [{ entity: 'player', phase: 'begin' }],
      })
      t.after(() => low.free())
      run(low, 1, { x: 0, y: 0, jump: true })
      for (let i = 2; i < landing; i++) {
        const elapsed = 0.01 * i - hitTime
        near(run(low, 1)[2], 5 - 500 * elapsed ** 2)
        near(low.characters()!.player.verticalSpeed, -1000 * elapsed)
        assert.equal(low.characters()!.player.blocked, i === 2)
        assert.equal(low.supportChange(0), undefined)
      }
      near(run(low, 1)[2], 4)
      assert.equal(low.supportChange(0)?.ground, 'floor')
    }
  })
  test(backend + ' semiImplicit keeps the prior ceiling pause', async (t) => {
    const low = await openPhysics(evaluate(scene(backend, { ceiling }, { flight: 'semiImplicit' })))
    t.after(() => low.free())
    run(low, 1, { x: 0, y: 0, jump: true })
    near(run(low, 1)[2], 5)
    assert.equal(low.characters()!.player.verticalSpeed, 0)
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
    assert.equal(loss.ticks, 90)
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

function turntable(
  backend: string,
  degrees: number,
  solids: Parameters<typeof scene>[1] = {},
  substeps = 1,
  duration = 1,
) {
  const s = scene(backend, solids, {}, substeps)
  return {
    ...s,
    physics: {
      ...s.physics,
      bodies: { ...s.physics.bodies, floor: { type: 'kinematic', shape: 'box' } },
    },
    animation: {
      duration,
      tracks: [
        {
          target: 'parts.floor.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: duration, value: [0, 0, degrees] },
          ],
        },
      ],
    },
  }
}
for (const backend of ['native', 'rapier']) {
  test(backend + ' rides a yawing lift and detaches without changing facing on jump', async (t) => {
    const s = turntable(backend, -180, {}, 4)
    const w = await openPhysics(
      evaluate({
        ...s,
        animation: {
          ...s.animation,
          tracks: [
            ...s.animation.tracks,
            {
              target: 'parts.floor.position',
              keys: [
                { time: 0, value: [0, 0, -1] },
                { time: 1, value: [4, 2, 9] },
              ],
            },
          ],
        },
      }),
    )
    t.after(() => w.free())
    const [x, y, z] = run(w, 50)
    near(x, 2)
    near(y, 11)
    near(z, 9)
    near(w.transforms().player[0], 4)
    assert.equal(w.characters()!.player.ground, 'floor')
    const jump = run(w, 1, { x: 0, y: 0, jump: true })
    near(jump[0], x)
    near(jump[1], y)
    assert.ok(jump[2] > z)
    assert.equal(w.characters()!.player.ground, null)
  })
  test(
    backend + ' clips rider travel against a post on the arc even for a full turn in one tick',
    async (t) => {
      for (const degrees of [90, 360]) {
        // The endpoint chord of the quarter turn clears the post by 2.9289 mm
        // at its center. Only the curved path intersects it.
        const a = -10 / Math.sqrt(2)
        const s = turntable(backend, degrees, { post: box([a, a, 4], [0.2, 0.2, 8]) }, 1, 0.01)
        const w = await openPhysics(evaluate(s))
        t.after(() => w.free())
        const [x, y] = run(w, 1)
        assert.equal(w.characters()!.player.blocked, true)
        near(Math.hypot(x, y), 10)
        near(Math.hypot(x - a + 0.1, y - a - 0.1), 2)
        assert.ok(x < a && y > a)
      }
    },
  )
}

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' Tide Dial carries the rider through a full loop and rewards a timed jump',
    async () => {
      const frame = evaluate({ ...tide, physics: { ...tide.physics, backend } })
      const afterLoop = await replay(frame, [{ x: 0, y: 0, ticks: 450 }])
      assert.equal(afterLoop.status, 'playing')
      assert.equal(afterLoop.characters!.rider.ground, 'dial')
      near(afterLoop.transforms.rider[12], 0)
      near(afterLoop.transforms.rider[13], 12)
      const early = await replay(frame, [{ x: 0, y: 1, ticks: 150, action: true }])
      assert.equal(early.status, 'lost')
      assert.equal(early.ticks, 46)
      const win = await replay(frame, ride.inputs)
      assert.equal(win.status, 'won')
      assert.equal(win.ticks, 123)
      assert.equal(win.characters!.rider.ground, null)
    },
  )
}
test(
  'Tide Dial plays the recorded jump in the standalone package',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    await verifyOfflineWin(t, evaluate(tide), ride)
  },
)

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' upright riders follow rising and falling decks through the footprint, without drift',
    async (t) => {
      for (const [axis, degrees] of [
        [1, 25],
        [1, -25],
        [0, 30],
      ]) {
        const s = turntable(backend, 0, {}, 2)
        const value = [0, 0, 0]
        value[axis] = degrees
        s.animation.tracks[0].keys = [
          { time: 0, value: [0, 0, 0] },
          { time: 0.5, value },
          { time: 1, value: [0, 0, 0] },
        ]
        const w = await openPhysics(evaluate(s))
        t.after(() => w.free())
        for (let i = 1; i <= 100; i++) {
          const [x, y, z] = run(w, 1)
          const angle = (((degrees * Math.min(i, 100 - i)) / 50) * Math.PI) / 180
          // Rotate the deck-local point (-10,0,1) about the deck origin.
          // On a slope the uphill edge of the radius-2 foot touches first.
          near(x, axis === 1 ? -10 * Math.cos(angle) + Math.sin(angle) : -10)
          near(y, axis === 0 ? -Math.sin(angle) : 0)
          near(
            z,
            -1 +
              Math.cos(angle) +
              (axis === 1 ? 10 * Math.sin(angle) : 0) +
              4 +
              2 * Math.abs(Math.tan(angle)),
          )
          assert.equal(w.characters()!.player.ground, 'floor')
        }
      }
    },
  )
  test(backend + ' loses support and slides when a driven deck exceeds the slope limit', async (t) => {
    const s = turntable(backend, 0)
    s.animation.tracks[0].keys[1].value = [0, 60, 0]
    const w = await openPhysics(evaluate(s))
    t.after(() => w.free())
    const [x] = run(w, 75)
    assert.equal(w.characters()!.player.grounded, true)
    run(w, 1)
    assert.equal(w.characters()!.player.ground, null)
    assert.ok(run(w, 24)[0] > x)
    assert.equal(w.characters()!.player.grounded, false)
  })
  test(backend + ' supports a rider on the moving child of a compound', async (t) => {
    const s = turntable(backend, 0)
    s.animation.tracks[0].keys[1].value = [0, 20, 0]
    const w = await openPhysics(
      evaluate({
        ...s,
        parts: {
          ...s.parts,
          floor: box([0, 0, -1], [2, 2, 2]),
          wing: { ...box([-10, 0, 0], [12, 12, 2]), parent: 'floor' },
        },
        physics: {
          ...s.physics,
          bodies: {
            ...s.physics.bodies,
            floor: { ...s.physics.bodies.floor, compound: { wing: 'box' } },
          },
        },
      }),
    )
    t.after(() => w.free())
    const [x, , z] = run(w, 100)
    const angle = Math.PI / 9
    near(x, -10 * Math.cos(angle) + Math.sin(angle))
    near(z, 3 + Math.cos(angle) + 10 * Math.sin(angle) + 2 * Math.tan(angle))
    assert.equal(w.characters()!.player.ground, 'floor')
  })
}

for (const backend of ['native', 'rapier']) {
  test(backend + ' temporary edits survive trace capture without changing the saved game', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Tide Dial',
      scene: evaluate({ ...tide, physics: { ...tide.physics, backend } }).scene,
    })
    const changes = patchSchema.parse(tilt)
    const args = { revision, changes, ...ride }
    assert.partialDeepStrictEqual(await studio.call('play', args), { status: 'won', ticks: 126 })
    const trace = await studio.call('trace_game', {
      ...args,
      capture: true,
      stride: 1,
      observe: ['rider'],
    })
    assert.equal(trace.capture?.replay.tick, 126)
    assert.equal(trace.samples.at(-1)?.status, 'won')
    assert.equal(trace.samples[90].characters!.rider.ground, 'dial')
    assert.ok(trace.capture)
    const pose = await studio.call('sample', {
      ...trace.capture,
      replay: { ...trace.capture.replay, tick: 90 },
    })
    near(pose.parts!.rider.position[2], 6.8229823)
    assert.partialDeepStrictEqual(await studio.call('play', ride), { status: 'won', ticks: 123 })
    assert.equal((await studio.call('inspect', {})).revision, revision)
    if (process.env.TEST_CHROME && backend === 'native') {
      const { html } = await studio.call('package_game', { revision, changes, replay: ride })
      await verifyOfflinePlayback(t, html)
    }
  })
}

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' free flight agrees with uniform acceleration before and after the apex',
    async (t) => {
      for (const substeps of [1, 2, 4, 8]) {
        const w = await openPhysics(evaluate(scene(backend, {}, { jumpSpeed: 103 }, substeps)))
        t.after(() => w.free())
        w.moveCharacter('player', { x: 0, y: 0, jump: true })
        for (let i = 1; i <= 20; i++) {
          const seconds = i * 0.01
          near(run(w, 1)[2], 4 + 103 * seconds - 500 * seconds ** 2)
          near(w.characters()!.player.verticalSpeed, 103 - 1000 * seconds)
        }
        near(run(w, 1)[2], 4)
        assert.equal(w.characters()!.player.ground, 'floor')
      }
    },
  )
  test(
    backend + ' checks the interior apex even when a short jump ends at its start height',
    async (t) => {
      const w = await openPhysics(
        evaluate(scene(backend, { roof: box([0, 0, 9.008], [40, 20, 2]) }, { jumpSpeed: 5 })),
      )
      t.after(() => w.free())
      near(run(w, 1, { x: 0, y: 0, jump: true })[2], 4)
      assert.equal(w.characters()!.player.ground, 'floor')
      assert.equal(w.characters()!.player.blocked, true)
      near(run(w, 1)[2], 4)
    },
  )
  test(backend + ' semiImplicit reproduces the previous Tide Dial recording', async () => {
    const rider = tide.physics.bodies.rider
    const frame = evaluate({
      ...tide,
      physics: {
        ...tide.physics,
        backend,
        bodies: {
          ...tide.physics.bodies,
          rider: { ...rider, walk: { ...rider.walk, flight: 'semiImplicit' } },
        },
      },
    })
    assert.partialDeepStrictEqual(await replay(frame, ride.inputs), { status: 'won', ticks: 122 })
  })
}

function movingGate(
  backend: string,
  substeps: number,
  from: number[],
  to: number[],
  dimensions: number[],
  walkerZ: number,
  wall = false,
  mesh = false,
) {
  const s = scene(
    backend,
    { gate: box(from, dimensions), ...(wall ? { wall: box([0, 0, 5], [2, 20, 10]) } : {}) },
    {},
    substeps,
  )
  return evaluate({
    ...s,
    parts: { ...s.parts, player: { ...s.parts.player, position: [-10, 0, walkerZ] } },
    physics: {
      ...s.physics,
      bodies: {
        ...s.physics.bodies,
        gate: { type: 'kinematic', shape: 'box', ...(mesh && { contactSurface: 'mesh' }) },
      },
    },
    animation: {
      duration: 1,
      loop: false,
      tracks: [
        {
          target: 'parts.gate.position',
          interpolation: 'linear',
          keys: [
            { time: 0, value: from },
            { time: 0.01, value: to },
            { time: 1, value: to },
          ],
        },
      ],
    },
  })
}
function slidingGate(backend: string, substeps: number, wall = false) {
  return movingGate(backend, substeps, [-20, 0, 5], [-2, 0, 5], [2, 20, 10], 4, wall)
}
function verticalGate(backend: string, substeps: number, from: number, to: number, mesh = false) {
  return movingGate(backend, substeps, [-10, 0, from], [-10, 0, to], [20, 20, 2], 12, false, mesh)
}
for (const backend of ['native', 'rapier']) {
  test(backend + ' sweeps a fast translating gate past a stationary walker', async (t) => {
    for (const substeps of [1, 4]) {
      const w = await openPhysics(slidingGate(backend, substeps))
      t.after(() => w.free())
      const [x, y, z] = run(w, 1)
      near(x, 1)
      near(y, 0)
      near(z, 4)
      assert.equal(w.characters()!.player.blocked, true)
      assert.equal(w.characters()!.player.ground, 'floor')
      near(run(w, 1)[0], 1)
    }
  })
  test(backend + ' reports a walker trapped by a closing gate', async (t) => {
    const w = await openPhysics(slidingGate(backend, 1, true))
    t.after(() => w.free())
    assert.throws(() => run(w, 1), /trapped by gate/)
  })
}

for (const backend of ['native', 'rapier']) {
  for (const mesh of [false, true]) {
    const label = backend + (mesh ? ' mesh' : ' primitive')
    // Rapier stores body positions as f32 between substeps.
    const liftTolerance = backend === 'rapier' ? 5e-6 : 1e-7
    test(label + ' diagonal lift carries only after contact and measures only the push', async (t) => {
      const time = 10 / (2400 + Math.sqrt(2400 ** 2 + 2 * 1000 * 5))
      for (const n of [1, 4, 8]) {
        const lift = movingGate(backend, n, [-10, 0, 2], [2, 6, 26], [20, 20, 2], 12, false, mesh)
        const w = await openPhysics(lift)
        t.after(() => w.free())
        const [x, y, z] = run(w, 1)
        const t1 = Math.ceil(time * n / 0.01) * 0.01 / n
        assert.ok(Math.abs(x - (2 - 1200 * time)) < liftTolerance, String(x))
        assert.ok(Math.abs(y - (6 - 600 * time)) < liftTolerance, String(y))
        near(z, 31)
        const actor = w.characters()!.player
        assert.equal(actor.ground, 'gate')
        const hit = actor.pushes![0]
        near(hit.deltaMm[0], 0)
        near(hit.deltaMm[1], 0)
        near(hit.distanceMm, hit.deltaMm[2])
        assert.ok(Math.abs(hit.distanceMm - 2400 * (t1 - time)) < liftTolerance)
      }
    })
    test(label + ' landing within the original deck height carries only after impact', async (t) => {
      // The rider falls 0.05 mm over a tick and starts just 0.03 mm above the deck.
      const time = 0.06 / (100 + Math.sqrt(100 ** 2 + 2 * 1000 * 0.03))
      for (const n of [1, 4, 8]) {
        const lift = movingGate(backend, n, [-10, 0, 2], [-5, 0, 3], [20, 20, 2], 7.03, false, mesh)
        const w = await openPhysics(lift)
        t.after(() => w.free())
        const [x, , z] = run(w, 1)
        assert.ok(Math.abs(x - (-5 - 500 * time)) < liftTolerance, String(x))
        near(z, 8)
        assert.equal(w.characters()!.player.ground, 'gate')
      }
    })
    test(label + ' diagonal side contact does not lift a walker', async (t) => {
      const gate = movingGate(backend, 1, [-20, 0, 5], [-2, 0, 7], [2, 20, 10], 4, false, mesh)
      const w = await openPhysics(gate)
      t.after(() => w.free())
      const [x, , z] = run(w, 1)
      near(x, 1)
      near(z, 4)
      assert.equal(w.characters()!.player.ground, 'floor')
      near(w.characters()!.player.pushes![0].distanceMm, 11)
    })
    test(label + ' fast lift catches an airborne walker and reports support', async (t) => {
      // The lift closes a 5 mm gap at 2400 mm/s while the walker
      // accelerates down at 1000 mm/s². Solve 5 = 2400t + 500t².
      const contactTime = 10 / (2400 + Math.sqrt(2400 ** 2 + 2 * 1000 * 5))
      const watch = { entity: 'player', phase: 'begin', ground: 'gate' } as const
      for (const n of [1, 2, 4, 8]) {
        const frame = verticalGate(backend, n, 2, 26, mesh)
        const w = await openPhysics(frame, { supportWatches: [watch] })
        t.after(() => w.free())
        near(run(w, 1)[2], 31)
        const player = w.characters()!.player
        assert.equal(player.ground, 'gate')
        assert.equal(player.verticalSpeed, 0)
        // This box top is split along the center diagonal into faces 8 and 9.
        assert.equal(player.groundTriangle, mesh ? 8 : undefined)
        const hit = w.supportChange(0)
        assert.equal(hit?.substep, Math.ceil((contactTime * n) / 0.01))
        assert.equal(hit?.triangle, player.groundTriangle)
        near(run(w, 1)[2], 31)
        assert.equal(w.supportChange(0), undefined)
        const level = evaluate({
          ...frame.scene,
          game: {
            ...game.game,
            player: 'player',
            rules: [
              {
                on: { type: 'support', ...watch, ...(mesh && { triangles: [8] }) },
                actions: [{ type: 'score', amount: 1 }],
              },
            ],
          },
        })
        const result = await replay(level, [{ ticks: 2, x: 0, y: 0 }])
        assert.equal(result.status, 'won')
        assert.equal(result.ticks, 1)
      }
    })
    test(label + ' descending ceiling displaces a walker and permits an exact fit', async (t) => {
      for (const n of [1, 4]) {
        for (const end of [11, 9]) {
          const w = await openPhysics(verticalGate(backend, n, 24, end, mesh))
          t.after(() => w.free())
          near(run(w, 1)[2], end - 5)
          const player = w.characters()!.player
          assert.equal(player.blocked, true)
          assert.equal(player.ground, end === 9 ? 'floor' : null)
          assert.ok(run(w, 1)[2] <= end - 5 + 0.001)
        }
        const trapped = await openPhysics(verticalGate(backend, n, 24, 8, mesh))
        t.after(() => trapped.free())
        assert.throws(() => run(trapped, 1), /trapped by gate/)
      }
    })
  }
}

function keyedGate(frame: ReturnType<typeof movingGate>, points: number[][], loop = false) {
  const duration = 0.01
  return evaluate({
    ...frame.scene,
    animation: {
      duration,
      loop,
      tracks: [
        {
          target: 'parts.gate.position',
          interpolation: 'linear',
          keys: points.map((value, i) => ({ time: (duration * i) / (points.length - 1), value })),
        },
      ],
    },
  })
}

for (const backend of ['native', 'rapier']) {
  test(backend + ' follows a reversing gate through a full loop inside one step', async (t) => {
    const path = [
      [-20, 0, 5],
      [-2, 0, 5],
      [-20, 0, 5],
    ]
    for (const n of [1, 2, 4]) {
      const w = await openPhysics(keyedGate(slidingGate(backend, n), path, true))
      t.after(() => w.free())
      near(run(w, 1)[0], 1)
      assert.equal(w.characters()!.player.blocked, true)
      w.reset('player')
      near(run(w, 1)[0], 1)
    }
    const trapped = await openPhysics(keyedGate(slidingGate(backend, 1, true), path, true))
    t.after(() => trapped.free())
    assert.throws(() => run(trapped, 1), /trapped by gate/)
  })
  test(backend + ' a detour around the walker does not push along the endpoint chord', async (t) => {
    const path = [
      [-20, 0, 5],
      [-20, 20, 5],
      [-2, 20, 5],
      [-2, 0, 5],
    ]
    const w = await openPhysics(keyedGate(slidingGate(backend, 1), path))
    t.after(() => w.free())
    near(run(w, 1)[0], -10)
    assert.equal(w.characters()!.player.blocked, false)
  })
  test(backend + ' detects a midstep lift catch and carries the rider down on the return', async (t) => {
    const path = [
      [-10, 0, 2],
      [-10, 0, 26],
      [-10, 0, 2],
    ]
    const watch = { entity: 'player', phase: 'begin', ground: 'gate' } as const
    const w = await openPhysics(keyedGate(verticalGate(backend, 1, 2, 26, true), path), {
      supportWatches: [watch],
    })
    t.after(() => w.free())
    near(run(w, 1)[2], 7)
    assert.equal(w.characters()!.player.ground, 'gate')
    assert.equal(w.supportChange(0)?.substep, 1)
  })
}

test('a gate inherits its parent reversal and the walker spends only one tick of input', async (t) => {
  const { scene: s } = slidingGate('native', 1)
  const frame = evaluate({
    ...s,
    parts: {
      ...s.parts,
      carrier: box([-20, 0, 5], [1, 1, 1]),
      gate: { ...s.parts!.gate, parent: 'carrier', position: [0, 0, 0] },
    },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.carrier.position',
          interpolation: 'linear',
          keys: [
            { time: 0, value: [-20, 0, 5] },
            { time: 0.006, value: [-2, 0, 5] },
            { time: 0.01, value: [-20, 0, 5] },
          ],
        },
      ],
    },
  })
  const w = await openPhysics(frame)
  t.after(() => w.free())
  const [x, y] = run(w, 1, { x: 0, y: 1 })
  near(x, 1)
  near(y, 1)
  assert.equal(w.characters()!.player.blocked, true)
  run(w, 1)
  assert.equal(w.characters()!.player.blocked, false)
})

test('a landing at an internal key does not repeat a jump request', async (t) => {
  const { scene: s } = slidingGate('native', 1)
  const frame = evaluate({
    ...s,
    physics: {
      ...s.physics,
      bodies: {
        ...s.physics!.bodies,
        player: { type: 'kinematic', shape: 'cylinder', walk: { speed: 100, jumpSpeed: 2.5 } },
      },
    },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.gate.position',
          keys: [
            { time: 0, value: [-20, 0, 5] },
            { time: 0.006, value: [-21, 0, 5] },
            { time: 0.01, value: [-20, 0, 5] },
          ],
        },
      ],
    },
  })
  const w = await openPhysics(frame)
  t.after(() => w.free())
  const [x, , z] = run(w, 1, { ...right, jump: true })
  near(x, -9)
  near(z, 4)
  assert.equal(w.characters()!.player.ground, 'floor')
})

function swingGate(backend: string, degrees: number, substeps: number, mesh = false, wall = false) {
  const s = scene(
    backend,
    { gate: box([0, 0, 5], [2, 80, 10]), ...(wall ? { stop: box([0, -5, 5], [40, 1, 10]) } : {}) },
    {},
    substeps,
  )
  return evaluate({
    ...s,
    physics: {
      ...s.physics,
      bodies: {
        ...s.physics.bodies,
        gate: { type: 'kinematic', shape: 'box', ...(mesh && { contactSurface: 'mesh' }) },
      },
    },
    animation: {
      duration: 0.01,
      loop: false,
      tracks: [
        {
          target: 'parts.gate.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 0.01, value: [0, 0, degrees] },
          ],
        },
      ],
    },
  })
}
for (const backend of ['native', 'rapier']) {
  test(backend + ' rotating gate sweeps through a walker in either direction', async (t) => {
    for (const mesh of [false, true])
      for (const degrees of [60, 90, -90, 360])
        for (const n of [1, 4]) {
          const w = await openPhysics(swingGate(backend, degrees, n, mesh))
          t.after(() => w.free())
          const [x, y, z] = run(w, 1)
          near(z, 4)
          const state = w.characters()!.player
          assert.equal(state.ground, 'floor')
          if (degrees === 60) {
            assert.equal(state.blocked, false)
            near(x, -10)
            near(y, 0)
            continue
          }
          assert.equal(state.blocked, true)
          // In the gate frame, the center stays one radius beyond the face.
          // Frictionless sliding gives dy/dθ = -x = 3 mm/radian after contact.
          const angle = (degrees * Math.PI) / 180
          near(x * Math.cos(angle) + y * Math.sin(angle), -3)
          const slide = Math.sqrt(100 - 9) + 3 * (Math.abs(angle) - Math.acos(0.3))
          const actual = Math.abs(-x * Math.sin(angle) + y * Math.cos(angle))
          assert.ok(
            Math.abs(actual - slide) < 0.002,
            JSON.stringify({ actual, slide, degrees, n, mesh }),
          )
          const rest = run(w, 1)
          near(rest[0], x)
          near(rest[1], y)
        }
  })
  test(backend + ' rotating gate detects trapping against a stationary wall', async (t) => {
    const w = await openPhysics(swingGate(backend, 90, 1, false, true))
    t.after(() => w.free())
    assert.throws(() => run(w, 1), /trapped by gate/)
  })
}

for (const backend of ['native', 'rapier']) {
  test(backend + ' a step key does not sweep through intervening gate angles', async (t) => {
    const { scene: s } = swingGate(backend, 180, 1)
    const frame = evaluate({
      ...s,
      animation: {
        ...s.animation,
        tracks: s.animation!.tracks.map((track) => ({ ...track, interpolation: 'step' })),
      },
    })
    const w = await openPhysics(frame)
    t.after(() => w.free())
    near(run(w, 1)[0], -10)
    assert.equal(w.characters()!.player.blocked, false)
  })
  test(backend + ' an offset gate turning with its parent pushes a spherical walker', async (t) => {
    const { scene: s } = swingGate(backend, 90, 1)
    const frame = evaluate({
      ...s,
      parts: {
        ...s.parts,
        pivot: box([0, 0, 5], [1, 1, 1]),
        gate: { ...s.parts!.gate, parent: 'pivot', position: [0, 15, 0], dimensions: [2, 30, 10] },
        player: { ...s.parts!.player, shape: 'sphere', position: [-10, 0, 2], dimensions: [4, 4, 4] },
      },
      physics: {
        ...s.physics,
        bodies: { ...s.physics!.bodies, player: { ...s.physics!.bodies.player, shape: 'sphere' } },
      },
      animation: {
        ...s.animation,
        tracks: s.animation!.tracks.map((track) => ({
          ...track,
          target: 'parts.pivot.rotation',
          interpolation: 'smoothstep',
        })),
      },
    })
    const w = await openPhysics(frame)
    t.after(() => w.free())
    const [x, y, z] = run(w, 1)
    near(y, -3)
    near(z, 2)
    near(x, -Math.sqrt(91) - 3 * Math.asin(0.3))
    assert.equal(w.characters()!.player.blocked, true)
  })
}

for (const backend of ['native', 'rapier']) {
  test(backend + ' a rotating push takes the walker into a scoring zone', async (t) => {
    const { scene: s } = swingGate(backend, 90, 1)
    const frame = evaluate({
      ...s,
      parts: { ...s.parts, zone: box([-10, -3.5, 4], [3, 1, 3]) },
      physics: {
        ...s.physics,
        bodies: { ...s.physics!.bodies, zone: { type: 'fixed', shape: 'box', sensor: true } },
      },
      animation: {
        duration: 1,
        tracks: [
          {
            target: 'parts.gate.rotation',
            keys: [
              { time: 0, value: [0, 0, 0] },
              { time: 0.39, value: [0, 0, 0] },
              { time: 0.4, value: [0, 0, 90] },
            ],
          },
        ],
      },
      game: {
        ...game.game,
        player: 'player',
        rules: [
          {
            on: { type: 'enter', entity: 'zone', other: 'player' },
            actions: [{ type: 'score', amount: 1 }],
          },
        ],
      },
    })
    const demo = { inputs: [{ ticks: 40, x: 0, y: 0 }] }
    const result = await replay(frame, demo.inputs)
    assert.equal(result.ticks, 40)
    assert.equal(result.status, 'won')
    near(result.transforms.player[13], -3)
    if (process.env.TEST_CHROME) await verifyOfflineWin(t, frame, demo)
  })
}

function rectangularWalker(
  backend: string,
  angle: number,
  facing: number,
  n: number,
  mesh: boolean,
  wall = false,
) {
  const { scene: s } = swingGate(backend, angle, n, mesh, wall)
  return evaluate({
    ...s,
    parts: {
      ...s.parts,
      floor: box([0, 0, -1], [100, 100, 2]),
      player: box([-10, 0, 4], [6, 3, 8], [0, 0, facing]),
    },
    physics: {
      ...s.physics,
      bodies: { ...s.physics!.bodies, player: { ...s.physics!.bodies.player, shape: 'box' } },
    },
  })
}
for (const backend of ['native', 'rapier']) {
  test(
    backend + ' offline rectangular walker scores from a rotating box push',
    { skip: !process.env.TEST_CHROME },
    async (t) => {
      const { scene: s } = rectangularWalker(backend, 90, 0, 1, false)
      const frame = evaluate({
        ...s,
        game: {
          ...game.game,
          player: 'player',
          rules: [
            {
              on: { type: 'walkPush', entity: 'player', source: 'gate', minDistanceMm: 1 },
              actions: [{ type: 'score', amount: 1 }],
            },
          ],
        },
      })
      const recording = { inputs: [{ ticks: 2, x: 0, y: 0 }] }
      assert.equal((await replay(frame, recording.inputs)).status, 'won')
      await verifyOfflineWin(t, frame, recording)
    },
  )
  test(backend + ' turning gates preserve rectangular walker clearance and facing', async (t) => {
    for (const mesh of [false, true])
      for (const facing of [0, 30, 90])
        for (const degrees of [45, 75, -90, 180, 360])
          for (const n of [1, 4]) {
            const w = await openPhysics(rectangularWalker(backend, degrees, facing, n, mesh))
            t.after(() => w.free())
            const [x, y, z] = run(w, 1)
            const angle = (degrees * Math.PI) / 180
            const delta = ((degrees - facing) * Math.PI) / 180
            const extent = 3 * Math.abs(Math.cos(delta)) + 1.5 * Math.abs(Math.sin(delta))
            const info = JSON.stringify({ mesh, facing, degrees, n, x, y, extent })
            assert.equal(w.characters()!.player.blocked, degrees !== 45, info)
            if (degrees === 45) {
              near(x, -10)
              near(y, 0)
            } else
              assert.ok(Math.abs(x * Math.cos(angle) + y * Math.sin(angle) + 1 + extent) < 0.002, info)
            near(z, 4)
            near(w.transforms().player[0], 6 * Math.cos((facing * Math.PI) / 180))
            assert.equal(w.characters()!.player.ground, 'floor', info)
            const rest = run(w, 1)
            near(rest[0], x)
            near(rest[1], y)
          }
  })
  test(backend + ' rectangular walker trapped by a rotating wall', async (t) => {
    const w = await openPhysics(rectangularWalker(backend, 90, 30, 1, true, true))
    t.after(() => w.free())
    assert.throws(() => run(w, 1), /trapped by gate/)
  })
}

test('a full gate turn can slide a rectangular walker off the edge of its floor', async (t) => {
  const { scene: s } = rectangularWalker('native', 360, 0, 1, false)
  const w = await openPhysics(
    evaluate({ ...s, parts: { ...s.parts, floor: box([0, 0, -1], [100, 50, 2]) } }),
  )
  t.after(() => w.free())
  const [, y, z] = run(w, 1)
  assert.ok(y - 1.5 > 25)
  assert.equal(w.characters()!.player.ground, null)
  assert.ok(run(w, 1)[2] < z)
})

const pushQuery = { entity: 'player', source: 'gate' }
for (const backend of ['native', 'rapier']) {
  test(backend + ' walker push totals cover substeps and reset between ticks', async (t) => {
    const w = await openPhysics(slidingGate(backend, 4))
    t.after(() => w.free())
    assert.equal(w.walkPush(pushQuery), undefined)
    run(w, 1)
    const hit = w.walkPush(pushQuery)!
    assert.equal(hit.firstSubstep, 2)
    assert.equal(hit.lastSubstep, 4)
    near(hit.distanceMm, 11)
    near(hit.deltaMm[0], 11)
    near(hit.deltaMm[1], 0)
    near(hit.deltaMm[2], 0)
    assert.equal(w.walkPush({ ...pushQuery, minDistanceMm: 12 }), undefined)
    const snapshot = w.characters()!.player
    assert.deepEqual(snapshot.pushes, [hit])
    snapshot.pushes![0].deltaMm[0] = 999
    hit.distanceMm = 999
    near(w.walkPush(pushQuery)!.deltaMm[0], 11)
    near(w.walkPush(pushQuery)!.distanceMm, 11)
    run(w, 1)
    assert.equal(w.walkPush(pushQuery), undefined)
    assert.equal(w.characters()!.player.pushes, undefined)
  })
  test(
    backend + ' a full turn reports integrated push travel separately from displacement',
    async (t) => {
      const w = await openPhysics(swingGate(backend, 360, 4))
      t.after(() => w.free())
      const [x, y, z] = run(w, 1)
      const hit = w.walkPush({ entity: 'player' })!
      near(hit.deltaMm[0], x + 10)
      near(hit.deltaMm[1], y)
      near(hit.deltaMm[2], z - 4)
      const angle = 2 * Math.PI - Math.acos(0.3)
      const expected = Math.sqrt(91) * angle + 1.5 * angle ** 2
      near(hit.distanceMm, expected)
      assert.ok(hit.distanceMm > Math.hypot(...hit.deltaMm) * 3)
    },
  )
  test(
    backend + ' a push threshold fires a game rule and stops sparse physics and gameplay traces',
    async (t) => {
      const studio = openStudio()
      t.after(() => studio.close())
      const { scene: s } = slidingGate(backend, 4)
      const query = { ...pushQuery, minDistanceMm: 10 }
      const frame = evaluate({
        ...s,
        animation: {
          ...s.animation,
          tracks: [
            {
              target: 'parts.gate.position',
              keys: [
                { time: 0, value: [-20, 0, 5] },
                { time: 0.39, value: [-20, 0, 5] },
                { time: 0.4, value: [-2, 0, 5] },
              ],
            },
          ],
        },
        game: {
          ...game.game,
          player: 'player',
          rules: [
            {
              on: { type: 'walkPush', ...query, minDistanceMm: 12 },
              actions: [{ type: 'finish', status: 'lost' }],
            },
            { on: { type: 'walkPush', ...query }, actions: [{ type: 'score', amount: 1 }] },
          ],
        },
      })
      const { revision } = await studio.call('replace', {
        scene: frame.scene,
        base: (await studio.call('inspect', {})).revision,
        label: 'Push',
      })
      const demo = { inputs: [{ ticks: 50, x: 0, y: 0 }] }
      const stop = { kind: 'walkPush' as const, ...query }
      const sim = await studio.call('simulate', { revision, steps: 50, stride: 50, stop })
      const trace = await studio.call('trace_game', { revision, ...demo, stride: 50, stop })
      const hit = trace.breakpoint
      assert.ok(hit?.kind === 'walkPush')
      assert.equal(hit.tick, 40)
      assert.deepEqual(sim.breakpoint, hit)
      const fired = trace.timeline.find((e) => e.kind === 'rule')
      assert.ok(fired?.kind === 'rule')
      assert.equal(fired.index, 1)
      assert.deepEqual(hit, { kind: 'walkPush', tick: fired.tick, ...fired.push })
      assert.deepEqual(
        trace.samples.map((s) => s.tick),
        [0, 40],
      )
      assert.equal(trace.samples.at(-1)?.status, 'won')
      await assert.rejects(
        studio.call('simulate', { revision, steps: 1, stop: { ...stop, entity: 'gate' } }),
        /walking character/,
      )
      await assert.rejects(
        studio.call('trace_game', { revision, ...demo, stop: { ...stop, source: 'floor' } }),
        /animated solid/,
      )
      if (process.env.TEST_CHROME) await verifyOfflineWin(t, frame, demo)
    },
  )
}
