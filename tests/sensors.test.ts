import './isolated.js'
import { verifyOfflineWin } from './offline-win.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  evaluate,
  openPhysics,
  openStudio,
  sceneSchema,
  createSession,
  type ShapeCast,
} from '../src/sdk.js'
import { replay } from '../src/game/session.js'
import game from '../examples/signal-run.json' with { type: 'json' }
import demo from '../examples/replays/signal-run.json' with { type: 'json' }
import example from '../examples/physics.json' with { type: 'json' }

function setup(backend: string, speed = 1000, substeps = 1) {
  return {
    ...example,
    parts: {
      gate: { shape: 'box', material: 'rim', position: [0, 0, 0], dimensions: [1, 8, 8] },
      ball: { shape: 'sphere', material: 'brass', position: [-5, 0, 0], dimensions: [2, 2, 2] },
    },
    physics: {
      backend,
      gravity: [0, 0, 0],
      dt: 0.01,
      substeps,
      bodies: {
        gate: { shape: 'box', type: 'fixed', layer: 'trigger', sensor: true },
        ball: { shape: 'sphere', type: 'dynamic', layer: 'actor', velocity: [speed, 0, 0] },
      },
    },
    game: {
      mode: 'sandbox',
      player: 'ball',
      instructions: 'Pass the gate',
      goal: 2,
      entities: {},
      rules: [
        {
          on: { type: 'enter', entity: 'gate', other: 'ball' },
          actions: [{ type: 'score', amount: 1 }],
        },
        { on: { type: 'exit', entity: 'gate', other: 'ball' }, actions: [{ type: 'score', amount: 1 }] },
      ],
    },
  }
}
const event = { sensor: 'gate', other: 'ball', substep: 1 }
const both = [
  { ...event, phase: 'begin' },
  { ...event, phase: 'end' },
]
for (const backend of ['native', 'rapier']) {
  test(backend + ' detects a complete transit without contact or deflection', async (t) => {
    const frame = evaluate(setup(backend))
    const w = await openPhysics(frame)
    t.after(() => w.free())
    const q = { from: 'ball', direction: [1, 0, 0], maxDistance: 20 } satisfies ShapeCast
    assert.equal(w.castShapes([q])[0], null)
    assert.equal(w.castShapes([{ ...q, includeSensors: true }])[0]?.distance, 3.5)
    assert.equal(w.castRays([{ ...q, includeSensors: true }])[0]?.distance, 4.5)
    w.step()
    assert.deepEqual(w.sensorState(), { overlaps: [], events: both })
    assert.deepEqual(w.contacts(), [])
    assert.ok(Math.abs(w.motion('ball').centerMm[0] - 5) < 1e-4)
    w.step()
    assert.deepEqual(w.sensorState(), { overlaps: [], events: [] })
    w.reset('ball')
    w.setCollisions('gate', [])
    w.step()
    assert.deepEqual(w.sensorState()?.events, [])
    w.reset('ball')
    w.setCollisions('gate', ['actor'])
    w.step()
    assert.deepEqual(w.sensorState()?.events, both)
    w.reset('ball')
    w.setCollisions('ball', [])
    w.step()
    assert.deepEqual(w.sensorState()?.events, [])
    const session = await createSession(frame)
    t.after(() => session.free())
    session.step({ x: 0, y: 0 })
    assert.equal(session.snapshot().status, 'won')
    assert.deepEqual(
      session.snapshot().events.map((e) => e.type),
      ['enter', 'exit', 'score', 'score', 'won'],
    )
  })
  test(backend + ' tracks sustained overlap, disabling, reactivation and reset', async (t) => {
    const w = await openPhysics(evaluate(setup(backend, 100)))
    t.after(() => w.free())
    for (let i = 0; i < 4; i++) w.step()
    assert.deepEqual(w.sensorState(), { events: [both[0]], overlaps: [['gate', 'ball']] })
    w.sensorState()!.overlaps[0][1] = 'bad'
    w.step()
    assert.deepEqual(w.sensorState(), { events: [], overlaps: [['gate', 'ball']] })
    w.enable('gate', false)
    w.step()
    assert.deepEqual(w.sensorState()?.events, [both[1]])
    w.enable('gate', true)
    w.reset('ball')
    w.step()
    assert.deepEqual(w.sensorState()?.events, [])
    for (let i = 0; i < 3; i++) w.step()
    assert.deepEqual(w.sensorState()?.events, [both[0]])
    w.reset('ball')
    w.step()
    assert.deepEqual(w.sensorState()?.events, [both[1]])
  })
  test(backend + ' trace and simulation stop on the same substep with sparse sampling', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const scene = sceneSchema.parse(setup(backend, 1000, 4))
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Gate',
      scene,
    })
    for (const phase of ['begin', 'end'] as const) {
      const stop = { kind: 'sensor' as const, entity: 'gate', other: 'ball', phase }
      const sim = await studio.call('simulate', { revision, steps: 10, stride: 10, stop })
      const trace = await studio.call('trace_game', {
        revision,
        inputs: [{ x: 0, y: 0, ticks: 10 }],
        stride: 10,
        stop,
      })
      assert.deepEqual(sim.breakpoint, { ...stop, tick: 1, substep: phase === 'begin' ? 2 : 3 })
      assert.deepEqual(trace.breakpoint, sim.breakpoint)
      assert.deepEqual(sim.frames.at(-1)?.sensors, trace.samples.at(-1)?.sensors)
    }
  })
}

for (const backend of ['native', 'rapier']) {
  test(backend + ' detects relative travel of a driven, tilted sensor', async (t) => {
    const s = setup(backend, 0)
    const frame = evaluate({
      ...s,
      parts: { ...s.parts, gate: { ...s.parts.gate, rotation: [0, 0, 30] } },
      physics: {
        ...s.physics,
        bodies: { ...s.physics.bodies, gate: { ...s.physics.bodies.gate, type: 'kinematic' } },
      },
      animation: {
        duration: 1,
        tracks: [
          {
            target: 'parts.gate.position',
            keys: [
              { time: 0, value: [-10, 0, 0] },
              { time: 0.01, value: [0, 0, 0] },
            ],
          },
        ],
      },
    })
    const w = await openPhysics(frame)
    t.after(() => w.free())
    w.step()
    assert.deepEqual(w.sensorState()?.events, both)
    assert.deepEqual(w.contacts(), [])
  })
  test(backend + ' Signal Run distinguishes gates from collecting pads', async () => {
    const frame = evaluate({ ...game, physics: { ...game.physics, backend } })
    const state = await replay(frame, demo.inputs)
    assert.equal(state.status, 'won')
    assert.deepEqual(
      state.events.filter((e) => e.type === 'enter').map((e) => [e.tick, e.entity]),
      [
        [36, 'pad0'],
        [109, 'pad1'],
        [181, 'pad2'],
      ],
    )
    const loss = await replay(frame, [{ x: 1, y: 0, ticks: 80 }])
    assert.equal(loss.status, 'lost')
    assert.equal(loss.events[0].entity, 'strip0')
  })
}

test('rigid triggers reject ambiguous and impossible rules', () => {
  const s = setup('native')
  assert.throws(
    () => evaluate({ ...s, game: { ...s.game, entities: { gate: { sensor: { radius: 3 } } } } }),
    /one sensor/,
  )
  for (const on of [
    { type: 'enter', entity: 'gate', other: 'gate' },
    { type: 'contact', entity: 'gate', other: 'ball' },
  ]) {
    assert.throws(
      () => evaluate({ ...s, game: { ...s.game, rules: [{ ...s.game.rules[0], on }] } }),
      /sensor/,
    )
  }
})
test(
  'Signal Run plays offline with rigid sensor rules',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    await verifyOfflineWin(t, evaluate(game), demo)
  },
)

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' a moving sphere sensor distinguishes simultaneous actors and filters game rules',
    async (t) => {
      const s = setup(backend, 0)
      const frame = evaluate({
        ...s,
        parts: {
          gate: { ...s.parts.gate, shape: 'sphere', dimensions: [2, 2, 2], position: [-5, 0, 0] },
          ball: { ...s.parts.ball, position: [0, 1.9, 0] },
          other: { ...s.parts.ball, position: [0, -1.9, 0] },
          miss: { ...s.parts.ball, position: [0, 5, 0] },
        },
        physics: {
          ...s.physics,
          bodies: {
            gate: { ...s.physics.bodies.gate, type: 'dynamic', shape: 'sphere', velocity: [1000, 0, 0] },
            ball: s.physics.bodies.ball,
            other: s.physics.bodies.ball,
            miss: s.physics.bodies.ball,
          },
        },
        game: {
          ...s.game,
          goal: 4,
          rules: ['ball', 'other', 'miss', undefined].map((other) => ({
            on: { type: 'enter', entity: 'gate', other },
            actions: [{ type: 'score', amount: 1 }],
          })),
        },
      })
      const session = await createSession(frame)
      t.after(() => session.free())
      session.step({ x: 0, y: 0 })
      assert.deepEqual(
        session.sensorState()?.events.map((e) => [e.other, e.phase]),
        [
          ['ball', 'begin'],
          ['ball', 'end'],
          ['other', 'begin'],
          ['other', 'end'],
        ],
      )
      assert.equal(session.snapshot().score, 3)
      assert.ok(Math.abs(session.motion('gate').centerMm[0] - 5) < 1e-4)
    },
  )
}

for (const backend of ['native', 'rapier']) {
  for (const shape of ['box', 'cylinder']) {
    test(
      backend + ' detects a sphere crossing a rotating ' + shape + ' in either sensor role',
      async (t) => {
        for (const reverse of [false, true]) {
          const scene = setup(backend, 0)
          const box = shape === 'box'
          const frame = evaluate({
            ...scene,
            parts: {
              gate: { ...scene.parts.gate, shape, dimensions: box ? [16, 2, 2] : [2, 2, 16] },
              ball: { ...scene.parts.ball, position: box ? [5, 5, 0] : [5, 0, 5] },
            },
            physics: {
              ...scene.physics,
              bodies: {
                gate: { type: 'kinematic', shape, sensor: !reverse },
                ball: { type: 'fixed', shape: 'sphere', sensor: reverse },
              },
            },
            animation: {
              duration: 1,
              tracks: [
                {
                  target: 'parts.gate.rotation',
                  keys: [
                    { time: 0, value: [0, 0, 0] },
                    { time: 0.01, value: box ? [0, 0, 90] : [0, 90, 0] },
                  ],
                },
              ],
            },
            game: undefined,
          })
          const world = await openPhysics(frame)
          t.after(() => world.free())
          world.step()
          const identity = reverse
            ? { sensor: 'ball', other: 'gate' }
            : { sensor: 'gate', other: 'ball' }
          assert.deepEqual(world.sensorState(), {
            overlaps: [],
            events: both.map((e) => ({ ...e, ...identity })),
          })
          assert.deepEqual(world.contacts(), [])
        }
      },
    )
  }
}

for (const backend of ['native', 'rapier']) {
  for (const shape of ['box', 'cylinder']) {
    for (const other of ['box', 'cylinder']) {
      test(
        backend +
          ' rotating ' +
          shape +
          ' detects a narrow off-center transit of a ' +
          other +
          ' and rejects a near miss',
        async (t) => {
          const scene = setup(backend, 0)
          const box = shape === 'box'
          // At 17 degrees the probe lies on the long axis. Moving it out
          // of the plane by 0.101 mm clears both half widths by 0.001 mm.
          const angle = (17 * Math.PI) / 180
          const x = 7 * Math.cos(angle),
            y = 7 * Math.sin(angle)
          for (const gap of [0, 0.101]) {
            const frame = evaluate({
              ...scene,
              parts: {
                gate: { ...scene.parts.gate, shape, dimensions: box ? [16, 0.1, 0.1] : [0.1, 0.1, 16] },
                ball: {
                  ...scene.parts.ball,
                  shape: other,
                  dimensions: [0.1, 0.1, 0.1],
                  position: box ? [x, y, gap] : [y, gap, x],
                },
              },
              physics: {
                ...scene.physics,
                bodies: {
                  gate: { type: 'kinematic', shape, sensor: true },
                  ball: { type: 'fixed', shape: other },
                },
              },
              animation: {
                duration: 1,
                tracks: [
                  {
                    target: 'parts.gate.rotation',
                    keys: [
                      { time: 0, value: [0, 0, 0] },
                      { time: 0.01, value: box ? [0, 0, 90] : [0, 90, 0] },
                    ],
                  },
                ],
              },
              game: undefined,
            })
            const w = await openPhysics(frame)
            t.after(() => w.free())
            w.step()
            assert.deepEqual(w.sensorState(), { overlaps: [], events: gap ? [] : both })
            assert.deepEqual(w.contacts(), [])
          }
        },
      )
    }
  }
}

test('moving and turning box sensors agree with independent planar separating axes', async (t) => {
  let hits = 0,
    misses = 0
  for (let i = 0; i < 36; i++) {
    const speedA = ((35 + ((i * 23) % 110)) * Math.PI) / 180
    const speedB = (-(30 + ((i * 19) % 125)) * Math.PI) / 180
    const y = 2 + (i % 6)
    // Project each rectangle on all four face normals. For a clear path
    // each sampled separator must stay valid until the next sample.
    function gap(time: number) {
      const a = time * speedA,
        b = time * speedB
      const support = (d: number, l: number) => l * Math.abs(Math.cos(d)) + 0.2 * Math.abs(Math.sin(d))
      return Math.max(
        ...[a, b, a + Math.PI / 2, b + Math.PI / 2].map(
          (n) =>
            Math.abs((6 - 12 * time) * Math.cos(n) + y * Math.sin(n)) -
            support(n - a, 4) -
            support(n - b, 2),
        ),
      )
    }
    if (Math.min(gap(0), gap(1)) < 0.01) continue
    const steps = 512
    const min = Math.min(...Array.from({ length: steps + 1 }, (_, k) => gap(k / steps)))
    const bound = (12 + Math.hypot(4, 0.2) * speedA - Math.hypot(2, 0.2) * speedB) / steps
    if (min >= 0 && min <= bound) continue
    const scene = setup('native', 0)
    const tracks = ['gate', 'ball'].flatMap((name, k) => [
      {
        target: 'parts.' + name + '.rotation',
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 0.01, value: [0, 0, ((k ? speedB : speedA) * 180) / Math.PI] },
        ],
      },
      {
        target: 'parts.' + name + '.position',
        keys: [
          { time: 0, value: k ? [6, y, 0] : [0, 0, 0] },
          { time: 0.01, value: k ? [-1, y + 2, 0] : [5, 2, 0] },
        ],
      },
    ])
    const w = await openPhysics(
      evaluate({
        ...scene,
        game: undefined,
        parts: {
          gate: { ...scene.parts.gate, dimensions: [8, 0.4, 1] },
          ball: { ...scene.parts.ball, shape: 'box', dimensions: [4, 0.4, 1] },
        },
        physics: {
          ...scene.physics,
          bodies: {
            gate: { type: 'kinematic', shape: 'box', sensor: true },
            ball: { type: 'kinematic', shape: 'box' },
          },
        },
        animation: { duration: 1, tracks },
      }),
    )
    t.after(() => w.free())
    w.step()
    assert.deepEqual(w.sensorState(), { overlaps: [], events: min < 0 ? both : [] }, 'case ' + i)
    if (min < 0) hits++
    else misses++
  }
  assert.ok(hits >= 5 && misses >= 5, JSON.stringify({ hits, misses }))
})

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' a full turning trigger coalesces repeated crossings within an authored substep',
    async (t) => {
      const s = setup(backend, 0)
      const w = await openPhysics(
        evaluate({
          ...s,
          game: undefined,
          parts: {
            gate: { ...s.parts.gate, dimensions: [16, 1, 1] },
            ball: { ...s.parts.ball, position: [0, 6, 0] },
          },
          physics: {
            ...s.physics,
            bodies: { ...s.physics.bodies, gate: { ...s.physics.bodies.gate, type: 'kinematic' } },
          },
          animation: {
            duration: 1,
            tracks: [
              {
                target: 'parts.gate.rotation',
                keys: [
                  { time: 0, value: [0, 0, 0] },
                  { time: 0.01, value: [0, 0, 360] },
                ],
              },
            ],
          },
        }),
      )
      t.after(() => w.free())
      w.step()
      assert.deepEqual(w.sensorState(), { overlaps: [], events: both })
      w.step()
      assert.deepEqual(w.sensorState(), { overlaps: [], events: [] })
    },
  )
}

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' captures dynamic turns inside a single solver step for sensors and beams',
    async (t) => {
      const s = setup(backend, 0)
      const frame = evaluate({
        ...s,
        game: undefined,
        parts: {
          gate: { ...s.parts.gate, shape: 'sphere', position: [0, 6, 0], dimensions: [1, 1, 1] },
          ball: { ...s.parts.ball, shape: 'box', position: [0, 0, 0], dimensions: [16, 2, 2] },
        },
        physics: {
          ...s.physics,
          bodies: {
            gate: { type: 'fixed', shape: 'sphere', sensor: true },
            ball: { type: 'dynamic', shape: 'box', angularVelocity: [0, 0, 200 * Math.PI] },
          },
        },
      })
      const world = await openPhysics(frame, {
        rayTransit: { rays: [{ origin: [0, 6, -3], direction: [0, 0, 1], maxDistance: 6 }], index: 0 },
      })
      const control = await openPhysics(frame)
      t.after(() => {
        world.free()
        control.free()
      })
      world.step()
      control.step()
      assert.deepEqual(world.motion('ball'), control.motion('ball'))
      assert.deepEqual(world.sensorState(), { overlaps: [], events: both })
      const transit = world.rayTransit()!
      assert.equal(transit?.substep, 1)
      const expected = Math.acos(1 / 6) / (2 * Math.PI)
      assert.ok(
        Math.abs(transit.fraction - expected) < (backend === 'native' ? 1e-6 : 0.005),
        String(transit.fraction),
      )
    },
  )
}

test('native CCD reports the outbound crossing even when a rebound leaves both endpoints clear', async (t) => {
  const s = setup('native', 2000)
  const frame = evaluate({
    ...s,
    game: undefined,
    parts: {
      ...s.parts,
      wall: { shape: 'box', position: [5, 0, 0], dimensions: [2, 8, 8], material: 'rim' },
    },
    physics: {
      ...s.physics,
      bodies: {
        ...s.physics.bodies,
        ball: { ...s.physics.bodies.ball, restitution: 1 },
        wall: { type: 'fixed', shape: 'box', restitution: 1 },
      },
    },
  })
  const w = await openPhysics(frame, {
    rayTransit: { rays: [{ origin: [0, 0, -4], direction: [0, 0, 1], maxDistance: 8 }], index: 0 },
  })
  t.after(() => w.free())
  w.step()
  assert.ok(w.motion('ball').centerMm[0] < -1.5)
  assert.deepEqual(w.sensorState(), { overlaps: [], events: both })
  assert.ok(Math.abs(w.rayTransit()!.fraction - 0.2) < 1e-6)
})
