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
