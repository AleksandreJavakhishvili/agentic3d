import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openStudio, sceneSchema } from '../src/sdk.js'
import { replay } from '../src/game/session.js'
import { traceGame } from '../src/game/trace.js'
import { validateSandbox } from '../src/game/rules.js'
import { verifyOfflineWin } from './offline-win.js'
import scene from '../examples/light-relay.json' with { type: 'json' }
import demo from '../examples/replays/light-relay.json' with { type: 'json' }

const query = { from: 'orb', direction: [0, 1, 0], maxDistance: 60, layers: ['signal', 'shield'] }
const action = { x: 0, y: 0, action: true, ticks: 1 }
const options = { stride: 100, offset: 0, limit: 100 }
function fixture(rules: unknown[]) {
  return evaluate({ ...scene, game: { ...scene.game, rules } })
}
const score = { on: { type: 'action' }, actions: [{ type: 'score', amount: 1 }] }
const clear = { kind: 'ray', query, expect: 'clear' }
for (const backend of ['native', 'rapier']) {
  const frame = evaluate({ ...scene, physics: { ...scene.physics, backend } })
  test(backend + ' Light Relay selects the nearest relay and detects shield clearance', async () => {
    const won = await replay(frame, demo.inputs)
    assert.equal(won.status, 'won')
    assert.deepEqual(
      won.events.filter((e) => e.type === 'score').map((e) => e.tick),
      [34, 144, 214],
    )
    const lost = await traceGame(frame, { ...options, inputs: [{ x: 1, y: 0, ticks: 60 }, action] })
    assert.ok(lost.timeline.some((e) => e.kind === 'event' && e.type === 'lost'))
    assert.partialDeepStrictEqual(
      lost.timeline.find((e) => e.kind === 'rule'),
      { decision: 'fired', probe: { status: 'hit', hit: { body: 'westShield' } } },
    )
  })
  test(
    backend + ' Light Relay replay wins in a disconnected browser',
    { skip: !process.env.TEST_CHROME },
    async (t) => {
      await verifyOfflineWin(t, frame, demo)
    },
  )
}

test('rules query live colliders in action order and a disabled source cannot establish clearance', async () => {
  const fixed = { ...query, origin: [23, 0, 0] }
  const probe = { ...clear, query: fixed, expect: 'hit', target: 'west' }
  const disable = (target: string) => ({ ...score, actions: [{ type: 'enable', target, value: false }] })
  const frame = fixture([
    { ...score, probe },
    disable('westShield'),
    { ...score, probe },
    disable('west'),
    { ...score, probe: { ...clear, query: fixed } },
    disable('orb'),
    { ...score, probe: clear },
  ])
  const result = await traceGame(frame, { ...options, inputs: [action] })
  const decisions = result.timeline.filter((e) => e.kind === 'rule')
  assert.partialDeepStrictEqual(decisions[0], {
    decision: 'probe',
    probe: { status: 'hit', hit: { body: 'westShield' } },
  })
  assert.partialDeepStrictEqual(decisions[2], {
    decision: 'fired',
    probe: { status: 'hit', hit: { body: 'west' } },
  })
  assert.partialDeepStrictEqual(decisions[4], { decision: 'fired', probe: { status: 'clear' } })
  assert.partialDeepStrictEqual(decisions[6], { decision: 'probe', probe: { status: 'disabled' } })
  assert.equal(result.samples.at(-1)?.score, 2)
})

test('trace_game stops on a failed probe and exposes the first blocker even between samples', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('inspect', {})
  const { revision } = await studio.call('replace', {
    base,
    label: 'Relay',
    scene: sceneSchema.parse(scene),
  })
  const result = await studio.call('trace_game', {
    revision,
    inputs: [{ x: 1, y: 0, ticks: 143 }, action],
    stride: 100,
    stop: { kind: 'rule', index: 1, decision: 'probe' },
  })
  assert.partialDeepStrictEqual(result.breakpoint, {
    tick: 144,
    decision: 'probe',
    probe: { status: 'hit', hit: { body: 'center' } },
  })
  assert.equal(result.rules[1].probe, 1)
  assert.equal(result.samples.at(-1)?.tick, 144)
})

test('probe authoring rejects invalid bodies, layers, conflicting guards and unused report flags', () => {
  const check = (probe: unknown) => validateSandbox(fixture([{ ...score, probe }]))
  for (const patch of [{ from: 'missing' }, { exclude: ['missing'] }, { layers: ['missing'] }]) {
    assert.throws(() => check({ ...clear, query: { ...query, ...patch } }), /Unknown/)
  }
  assert.throws(() => check({ ...clear, expect: 'hit', target: 'missing' }), /Unknown/)
  assert.throws(() => check({ ...clear, target: 'west' }), /requires a hit/)
  assert.throws(
    () => check({ ...clear, kind: 'cast', query: { ...query, verify: true } }),
    /verification/,
  )
})
