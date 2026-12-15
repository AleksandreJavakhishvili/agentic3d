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
