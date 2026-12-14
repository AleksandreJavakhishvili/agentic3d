import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openStudio } from '../src/sdk.js'
import { jointCrossing } from '../src/physics/joint-crossing.js'
import { replay } from '../src/game/session.js'
import { verifyOfflineWin } from './offline-win.js'
import game from '../examples/return-trip.json' with { type: 'json' }
import demo from '../examples/replays/return-trip.json' with { type: 'json' }
import dial from '../examples/dial-catch.json' with { type: 'json' }

const gate = { joint: 'shuttle', metric: 'travelMm', direction: 'rising', at: 54 } as const
test('hinge crossings follow the short arc through the wrap and ignore disabled joints', () => {
  const at = (angleRad: number, active = true) => ({ arm: { angleRad, active, gapMm: 0 } })
  const angle = { joint: 'arm', metric: 'angleRad', at: Math.PI, direction: 'rising' } as const
  assert.ok(jointCrossing(angle, at(3), at(-3)))
  assert.ok(jointCrossing({ ...angle, direction: 'falling' }, at(-3), at(3)))
  assert.equal(jointCrossing({ ...angle, direction: 'falling', at: 0 }, at(3), at(-3)), undefined)
  assert.equal(jointCrossing(angle, at(3, false), at(-3)), undefined)
  assert.equal(jointCrossing(angle, at(3), at(-3, false)), undefined)
  assert.ok(jointCrossing(angle, at(3), at(Math.PI)))
  assert.equal(jointCrossing(angle, at(-Math.PI), at(-3)), undefined)
})
for (const backend of ['native', 'rapier'] as const) {
  const frame = evaluate({ ...game, physics: { ...game.physics, backend } })
  test(backend + ' rules share pre-reset motion and ignore teleports between ticks', async () => {
    const on = { type: 'joint', ...gate, at: 2 }
    const reset = evaluate({
      ...game,
      physics: { ...game.physics, backend },
      game: {
        ...game.game,
        goal: 10,
        rules: [
          { on, once: true, actions: [{ type: 'reset', target: 'car' }] },
          { on, actions: [{ type: 'score', amount: 1 }] },
          { on: { ...on, direction: 'falling', at: 1 }, actions: [{ type: 'finish', status: 'lost' }] },
          { on: { ...on, metric: 'speedMmS', at: 16 }, actions: [{ type: 'score', amount: 2 }] },
        ],
      },
    })
    const result = await replay(reset, [{ x: 0, y: 0, ticks: 60 }])
    assert.equal(result.status, 'playing')
    assert.equal(result.score, 6)
    assert.equal(result.events.filter((e) => e.type === 'reset').length, 1)
  })
  test(
    backend + ' shuttle crossings reverse a drive, score once per pass and stop sparse traces',
    async (t) => {
      const win = await replay(frame, demo.inputs)
      assert.equal(win.status, 'won')
      assert.equal(win.score, 4)
      assert.equal(win.ticks, backend === 'native' ? 892 : 893)
      const early = await replay(frame, [
        { ticks: 1, x: 0, y: 0, action: true },
        { ticks: 400, x: 0, y: 0 },
      ])
      assert.equal(early.status, 'lost')
      assert.equal(early.ticks, (await replay(frame, [{ ticks: 401, x: 0, y: 0 }])).ticks)
      const idle = [{ ticks: 400, x: 0, y: 0 }]
      assert.equal((await replay(frame, idle)).status, 'lost')
      const studio = openStudio()
      t.after(() => studio.close())
      const { revision } = await studio.call('replace', {
        scene: frame.scene,
        base: (await studio.call('inspect', {})).revision,
        label: 'Return Trip',
      })
      const stop = { kind: 'joint', ...gate } as const
      const sim = await studio.call('simulate', { revision, steps: 400, stride: 400, stop })
      const trace = await studio.call('trace_game', { revision, inputs: idle, stride: 400, stop })
      assert.deepEqual(trace.breakpoint, sim.breakpoint)
      const hit = trace.breakpoint
      assert.ok(hit?.kind === 'joint')
      assert.ok(hit.previous < gate.at && hit.value >= gate.at)
      assert.equal(sim.frames.length, 2)
      assert.equal(trace.samples.at(-1)!.tick, hit.tick)
      assert.equal(trace.samples.at(-1)!.score, 1)
      assert.equal(hit.value, sim.frames[1].joints!.shuttle.travelMm)
      const back = await studio.call('trace_game', {
        revision,
        ...demo,
        stride: 1000,
        stop: { ...stop, direction: 'falling', at: 4 },
      })
      const last = back.samples.at(-1)!
      assert.equal(last.score, 2)
      assert.equal(last.tick, backend === 'native' ? 450 : 449)
      const entry = back.timeline.find((e) => e.kind === 'rule' && e.index === 3)
      assert.ok(entry?.kind === 'rule' && entry.crossing)
      assert.ok(entry.crossing.previous > 4 && entry.crossing.value <= 4)
      assert.equal(entry.tick, last.tick)
      await assert.rejects(
        studio.call('simulate', { revision, steps: 2, stop: { ...stop, metric: 'angleRad' } }),
        /unavailable/,
      )
      await assert.rejects(
        studio.call('trace_game', { revision, inputs: idle, stop: { ...stop, joint: 'missing' } }),
        /Unknown joint/,
      )
    },
  )
  test(
    backend + ' packaged Return Trip completes offline',
    { skip: !process.env.TEST_CHROME },
    async (t) => verifyOfflineWin(t, frame, demo),
  )
  test(backend + ' hinge crossing responds to actual rotation', async () => {
    const run = evaluate({
      ...dial,
      physics: { ...dial.physics, backend },
      game: {
        ...dial.game,
        rules: [
          {
            on: { type: 'joint', joint: 'sweep', metric: 'angleRad', at: 0.5, direction: 'rising' },
            actions: [{ type: 'finish', status: 'won' }],
          },
        ],
      },
    })
    const result = await replay(run, [{ x: 0, y: 0, ticks: 200 }])
    assert.equal(result.status, 'won')
    assert.ok(result.joints!.sweep.angleRad! >= 0.5)
  })
}
test('game rejects an incompatible joint metric before starting', () => {
  assert.throws(
    () =>
      evaluate({
        ...game,
        game: {
          ...game.game,
          rules: [{ ...game.game.rules[0], on: { ...gate, type: 'joint', metric: 'speedRadS' } }],
        },
      }),
    /unavailable/,
  )
})
