import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openPhysics, openStudio, sceneSchema } from '../src/sdk.js'
import { replay } from '../src/game/session.js'
import { traceGame } from '../src/game/trace.js'
import { validateSandbox } from '../src/game/rules.js'
import { verifyOfflineWin } from './offline-win.js'
import scene from '../examples/switchline.json' with { type: 'json' }
import demo from '../examples/replays/switchline.json' with { type: 'json' }

const query = (x: number) => ({
  origin: [x, -8, 0] as [number, number, number],
  direction: [0, 1, 0] as [number, number, number],
  maxDistance: 16,
})
function fixture(backend: string) {
  const part = (x: number, y: number) => ({
    shape: 'sphere',
    material: 'white',
    position: [x, y, 0],
    dimensions: [2, 2, 2],
  })
  const body = { shape: 'sphere', type: 'dynamic', velocity: [1000, 0, 0] }
  const rules = ['late', 'early'].map((target) => ({
    on: { type: 'rayTransit', query: query(0), target },
    actions: [{ type: 'score', amount: 1 }],
  }))
  return evaluate({
    ...scene,
    parts: { early: part(-3, -3), late: part(-7, 3) },
    physics: { backend, gravity: [0, 0, 0], dt: 0.01, bodies: { early: body, late: body } },
    game: { ...scene.game, goal: 2, player: 'early', entities: {}, rules },
  })
}
for (const backend of ['native', 'rapier']) {
  const frame = evaluate({ ...scene, physics: { ...scene.physics, backend } })
  test(backend + ' Switchline gates score once and a missed turn ends the run', async () => {
    const win = await replay(frame, demo.inputs)
    assert.equal(win.status, 'won')
    assert.deepEqual(
      win.events.filter((e) => e.type === 'score').map((e) => e.tick),
      [34, 214, 394],
    )
    const lost = await replay(frame, [{ x: 1, y: 0, ticks: 200 }])
    assert.equal(lost.status, 'lost')
    assert.equal(lost.score, 1)
  })
  test(
    backend + ' Switchline wins in an offline browser',
    { skip: !process.env.TEST_CHROME },
    async (t) => verifyOfflineWin(t, frame, demo),
  )
  test(
    backend + ' two rules and the debugger capture independent entries between empty readings',
    async () => {
      const r = await traceGame(fixture(backend), {
        stride: 20,
        offset: 0,
        limit: 20,
        inputs: [{ ticks: 2, x: 0, y: 0 }],
        rays: [query(1)],
        stop: { kind: 'rayTransit', index: 'any' },
      })
      assert.equal(r.breakpoint?.kind, 'rayTransit')
      if (r.breakpoint?.kind === 'rayTransit') assert.ok(Math.abs(r.breakpoint.fraction - 0.3) < 1e-5)
      const rules = r.timeline.filter((e) => e.kind === 'rule')
      assert.deepEqual(
        rules.map((e) => e.transit?.hit.body),
        ['late', 'early'],
      )
      assert.ok(Math.abs(rules[0].transit!.fraction - 0.6) < 1e-5)
      assert.ok(Math.abs(rules[1].transit!.fraction - 0.2) < 1e-5)
      assert.equal(r.samples.at(-1)?.score, 2)
    },
  )
}
test('SDK beam watches give detached per-tick results', async (t) => {
  const w = await openPhysics(fixture('native'), { rayWatches: [{ query: query(0) }] })
  t.after(() => w.free())
  w.step()
  assert.equal(w.rayTransit(), null)
  const first = w.rayCrossing(0)!
  assert.equal(first.hit.body, 'early')
  first.hit.body = 'changed'
  assert.equal(w.rayCrossing(0)?.hit.body, 'early')
  w.step()
  assert.equal(w.rayCrossing(0), null)
})
test('beam triggers reject missing or excluded targets', () => {
  for (const target of ['orb', 'missing']) {
    const on = { type: 'rayTransit', query: { ...query(0), exclude: ['orb'] }, target }
    assert.throws(
      () =>
        validateSandbox(
          evaluate({
            ...scene,
            game: { ...scene.game, rules: [{ on, actions: [{ type: 'score', amount: 1 }] }] },
          }),
        ),
      /excluded|Unknown probe body/,
    )
  }
})
test('command trace stops on the authored gate and reports its crossing point', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('inspect', {})
  await studio.call('replace', { base, label: 'Switchline', scene: sceneSchema.parse(scene) })
  const r = await studio.call('trace_game', { ...demo, stride: 400, stop: { kind: 'rule', index: 1 } })
  assert.partialDeepStrictEqual(r.breakpoint, {
    kind: 'rule',
    tick: 34,
    transit: { kind: 'rayTransit', hit: { body: 'orb' } },
  })
})

const beamRule = {
  on: { type: 'rayTransit', query: { part: 'strip', axis: 'x' }, target: 'orb' },
  actions: [{ type: 'score', amount: 1 }],
}
function turningGate(backend: string, rules: unknown[] = [beamRule], length = 8) {
  return evaluate({
    ...scene,
    parts: {
      pivot: { shape: 'box', material: 'gold', position: [2, 3, 4], dimensions: [2, 3, 4] },
      strip: {
        shape: 'box',
        material: 'mint',
        position: [5, 0, 0],
        parent: 'pivot',
        dimensions: [length, 0.1, 0.1],
      },
      orb: { shape: 'sphere', material: 'white', position: [7, 8, 4], dimensions: [2, 2, 2] },
    },
    physics: {
      backend,
      gravity: [0, 0, 0],
      dt: 0.01,
      bodies: { pivot: { type: 'kinematic', shape: 'box' }, orb: { type: 'dynamic', shape: 'sphere' } },
    },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.pivot.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 0.01, value: [0, 0, 90] },
            { time: 0.02, value: [0, 0, 0] },
            { time: 0.03, value: [0, 0, 90] },
          ],
        },
      ],
    },
    game: { ...scene.game, entities: {}, goal: 10, rules },
  })
}
const traceOptions = { inputs: [{ ticks: 3, x: 0, y: 0 }], stride: 3, offset: 0, limit: 20 }
for (const backend of ['native', 'rapier']) {
  test(
    backend + ' beam follows the rotating strip and resizing the visual changes its reach',
    async () => {
      const trace = await traceGame(turningGate(backend), traceOptions)
      const rules = trace.timeline.filter((e) => e.kind === 'rule')
      assert.deepEqual(
        rules.map((e) => e.tick),
        [1, 2, 3],
      )
      for (const { transit } of rules) {
        assert.ok(transit)
        assert.ok(
          Math.abs(transit.fraction - (Math.PI / 4 - Math.asin(1 / Math.sqrt(50))) / (Math.PI / 2)) <
            1e-5,
        )
        assert.ok(Math.abs(transit.hit.distance - 6) < 1e-5)
      }
      const short = await replay(turningGate(backend, undefined, 1), traceOptions.inputs)
      assert.equal(short.score, 0)
    },
  )
}
test('visibility changes apply to part beams on the next tick in either rule order', async () => {
  const toggle = (ticks: number, value: boolean) => ({
    on: { type: 'timer', ticks },
    once: true,
    actions: [{ type: 'enable', target: 'strip', value }],
  })
  const trace = await traceGame(
    turningGate('native', [toggle(1, false), toggle(2, true), beamRule]),
    traceOptions,
  )
  assert.deepEqual(
    trace.timeline.filter((e) => e.kind === 'rule' && e.index === 2).map((e) => e.tick),
    [1, 3],
  )
})
test('static strip uses its rotated mesh center line and rejects missing parts', () => {
  const frame = evaluate({
    ...scene,
    parts: {
      ...scene.parts,
      gate0: { ...scene.parts.gate0, rotation: [0, 0, 90], position: [8, 3, 1], dimensions: [1, 16, 1] },
    },
  })
  const query = validateSandbox(frame).beams.get(1)!.query
  assert.equal(query.maxDistance, 16)
  assert.ok(Math.abs(query.origin![0] - 16) < 1e-9)
  assert.ok(Math.abs(query.origin![1] - 3) < 1e-9)
  assert.ok(Math.abs(query.direction[0] + 1) < 1e-9)
  assert.throws(
    () => validateSandbox(evaluate({ ...scene, game: { ...scene.game, rules: [beamRule] } })),
    /Unknown beam part/,
  )
})
