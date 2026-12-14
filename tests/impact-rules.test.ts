import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openStudio, sceneSchema } from '../src/sdk.js'
import { traceGame } from '../src/game/trace.js'
import { impactLogSchema } from '../src/physics/impact-log.js'
import { replay } from '../src/game/session.js'
import level from '../examples/tempo.json' with { type: 'json' }
import demo from '../examples/replays/tempo.json' with { type: 'json' }
import { verifyOfflineWin } from './offline-win.js'

test('Tempo requires a controlled return between fast strikes', async () => {
  const frame = evaluate(level)
  const won = await replay(frame, demo.inputs)
  assert.ok(won.won)
  assert.equal(won.ticks, 543)
  assert.deepEqual(won.hidden, ['beatCap', 'echoCap', 'codaCap'])
  const held = await replay(frame, [demo.inputs[0], { x: -1, y: 0, ticks: 310 }, demo.inputs[3]])
  assert.equal(held.score, 1)
  assert.equal(held.won, false)
  assert.ok(held.events.some((e) => e.type === 'contact' && e.entity === 'echo'))
  const early = await replay(frame, [{ x: 0, y: 1, ticks: 180 }])
  assert.equal(early.score, 0)
})

test('rule traces retain the matching impulse when the log page excludes it', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Tempo',
    scene: sceneSchema.parse(level),
  })
  const args = {
    revision,
    ...demo,
    stride: 250,
    stop: { kind: 'rule' as const, index: 1, decision: 'fired' as const },
  }
  const plain = await studio.call('trace_game', args)
  const filtered = await studio.call('trace_game', {
    ...args,
    impactLog: { limit: 1, minClosingMmS: 45 },
  })
  assert.deepEqual(filtered.timeline, plain.timeline)
  assert.equal(filtered.impactLog!.total, 1)
  const hit = filtered.breakpoint
  assert.ok(hit?.kind === 'rule' && hit.impact)
  assert.equal(hit.tick, 391)
  assert.deepEqual(hit.impact.pair, ['pulse', 'echo'])
  assert.ok(hit.impact.closingMmS > 23 && hit.impact.closingMmS < 24)
  const amber = await studio.call('trace_game', {
    ...args,
    impactLog: { pair: ['echo', 'pulse'], maxClosingMmS: 34, minClosingMmS: 16 },
  })
  assert.deepEqual(amber.impactLog!.events, [hit.impact])
})

test('impact rules reject reversed bounds, incompatible solvers and immovable pairs', () => {
  const invalid = (on: object) =>
    evaluate({
      ...level,
      game: {
        ...level.game,
        rules: [{ ...level.game.rules[0], on: { ...level.game.rules[0].on, ...on } }],
      },
    })
  assert.throws(() => invalid({ minClosingMmS: 30, maxClosingMmS: 20 }), /minimum exceeds maximum/)
  assert.throws(() => invalid({ entity: 'echo' }), /dynamic body/)
  assert.throws(() => invalid({ other: 'pulse' }), /distinct bodies/)
  assert.throws(
    () => evaluate({ ...level, physics: { ...level.physics, backend: 'rapier' } }),
    /contactTiming requires native/,
  )
})

test(
  'Tempo wins in a disconnected standalone browser',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    await verifyOfflineWin(t, evaluate(level), demo)
  },
)

test('multiple rebounds activate a rule once per tick and keep the first qualifying response', async () => {
  const { pulse, beat, echo } = level.parts
  const wall = { ...level.physics.bodies.beat, restitution: 1 }
  const rule = (minNormalImpulseKgMmS: number) => ({
    on: { type: 'impact', entity: 'beat', other: 'pulse', minNormalImpulseKgMmS },
    actions: [{ type: 'score', amount: 1 }],
  })
  const frame = evaluate({
    ...level,
    parts: {
      pulse: { ...pulse, position: [0, 0, 4] },
      beat: { ...beat, position: [7.04, 0, 4] },
      echo: { ...echo, position: [-7.04, 0, 4] },
    },
    physics: {
      ...level.physics,
      bodies: {
        pulse: { ...level.physics.bodies.pulse, restitution: 1, velocity: [36, 0, 0] },
        beat: wall,
        echo: wall,
      },
    },
    game: { ...level.game, goal: 10, entities: {}, rules: [rule(71), rule(73)] },
  })
  const trace = await traceGame(frame, {
    inputs: [{ x: 0, y: 0, ticks: 1 }],
    stride: 1,
    limit: 100,
    offset: 0,
    impactLog: impactLogSchema.parse({}),
  })
  assert.equal(trace.impactLog!.total, 4)
  assert.equal(trace.rules[0].fired, 1)
  assert.equal(trace.rules[1].fired, 0)
  const first = trace.timeline.find((e) => e.kind === 'rule')
  assert.ok(first?.kind === 'rule')
  assert.deepEqual(first.impact, trace.impactLog!.events[0])
})

function portableTempo(backend: string) {
  const { contactTiming, ...physics } = level.physics
  const { bodies } = physics
  return evaluate({
    ...level,
    physics: { ...physics, backend, bodies: { ...bodies, pulse: { ...bodies.pulse, shape: 'sphere' } } },
  })
}

test('the same planar proxy, replay and strike thresholds win on both backends', async () => {
  for (const backend of ['native', 'rapier']) {
    const result = await traceGame(portableTempo(backend), {
      ...demo,
      stride: 50,
      offset: 0,
      limit: 100,
      impactLog: impactLogSchema.parse({ minClosingMmS: 1 }),
    })
    assert.equal(result.samples.at(-1)!.status, 'won')
    assert.deepEqual(
      result.impactLog!.events.map((e) => e.pair[1]),
      ['beat', 'echo', 'coda'],
    )
  }
})

test(
  'Rapier impact rules run in a disconnected browser',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    await verifyOfflineWin(t, portableTempo('rapier'), demo)
  },
)
