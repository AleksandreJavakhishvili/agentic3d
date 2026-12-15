import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openStudio, timeAction } from '../src/sdk.js'
import { inputTicks } from '../src/game/inputs.js'
import { verifyOfflinePlayback } from './offline-win.js'
import game from '../examples/beacon-steps.json' with { type: 'json' }
import shuttle from '../examples/return-trip.json' with { type: 'json' }
import route from '../examples/replays/return-trip.json' with { type: 'json' }

const search = { inputs: [{ x: 1, y: 0, ticks: 147 }], from: 47, through: 70, substeps: [2, 4, 8] }
for (const backend of ['native', 'rapier']) {
  test(backend + ' finds the middle of the ballistic interval and replays it', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const frame = evaluate({ ...game, physics: { ...game.physics, backend } })
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Timing',
      scene: frame.scene,
    })
    const r = await studio.call('time_action', { revision, ...search })
    assert.deepEqual(r.shared, [{ from: 49, through: 67 }])
    assert.equal(r.selected, 58)
    assert.equal(r.tested, 24)
    assert.deepEqual(
      r.levels.map((l) => l.substeps),
      [1, 2, 4, 8],
    )
    for (const l of r.levels) {
      assert.equal(l.baseline.status, 'lost')
      assert.equal(l.selected?.hit, 117)
    }
    assert.ok(r.replay)
    assert.partialDeepStrictEqual(await studio.call('play', { revision, ...r.replay }), {
      status: 'won',
      ticks: 117,
    })
    assert.equal((await studio.call('inspect', {})).revision, revision)
    if (process.env.TEST_CHROME) {
      const { html } = await studio.call('package_game', { revision, replay: r.replay })
      await verifyOfflinePlayback(t, html)
    }
  })
}
test('a resolution-specific win is excluded from the shared interval', async () => {
  const pip = game.physics.bodies.pip
  const frame = evaluate({
    ...game,
    physics: {
      ...game.physics,
      bodies: { ...game.physics.bodies, pip: { ...pip, walk: { ...pip.walk, flight: 'semiImplicit' } } },
    },
  })
  const r = await timeAction(frame, { ...search, through: 49, substeps: [4, 4, 1] })
  assert.equal(r.selected, null)
  assert.equal(r.replay, null)
  assert.deepEqual(
    r.levels.map((l) => l.successful),
    [[], [{ from: 49, through: 49 }]],
  )
})
test('retimes a motor reversal without changing the first button press', async () => {
  const r = await timeAction(evaluate(shuttle), { ...route, press: 2, from: 668, through: 674 })
  assert.equal(r.selected, 671)
  assert.equal(r.levels[0].baseline.status, 'lost')
  assert.equal(r.levels[0].selected?.score, 4)
  assert.deepEqual(r.replay, route)
})
test('tracks presses across axes changes, preserves other actions and skips conflicts', async () => {
  const frame = evaluate({
    ...game,
    game: {
      ...game.game,
      goal: 10,
      rules: [{ on: { type: 'action' }, actions: [{ type: 'score', amount: 1 }] }],
    },
  })
  const inputs = [
    { x: 1, y: 0, action: true, ticks: 2 },
    { x: 0, y: 1, action: true, ticks: 2 },
    { x: 0, y: 0, ticks: 3 },
    { x: 0, y: 0, action: true, ticks: 1 },
    { x: 0, y: 0, ticks: 6 },
  ]
  const r = await timeAction(frame, { inputs, from: 1, through: 13, hold: 2, press: 1, rule: 0 })
  assert.deepEqual(r.conflicts, [{ from: 6, through: 9 }])
  assert.deepEqual(r.shared, [
    { from: 1, through: 5 },
    { from: 10, through: 13 },
  ])
  assert.equal(r.selected, 3)
  assert.equal(r.tested, 9)
  assert.equal(r.levels[0].selected?.hit, 3)
  assert.equal(r.levels[0].selected?.status, 'playing')
  assert.ok(r.replay)
  const output = [...inputTicks(r.replay.inputs)]
  assert.deepEqual(
    output.flatMap((v, i) => (v.action ? [i + 1] : [])),
    [3, 4, 8],
  )
  assert.deepEqual(
    output.map((v) => v.y),
    [...inputTicks(inputs)].map((v) => v.y),
  )
})
test('does not credit an already finished game and validates bounds before running', async () => {
  const frame = evaluate({
    ...game,
    game: {
      ...game.game,
      rules: [{ on: { type: 'timer', ticks: 2 }, actions: [{ type: 'score', amount: 1 }] }],
    },
  })
  const result = await timeAction(frame, { ...search, from: 1, through: 4 })
  assert.deepEqual(result.shared, [{ from: 1, through: 2 }])
  assert.equal(result.levels[0].baseline.hit, 2)
  await assert.rejects(timeAction(frame, { ...search, rule: 1 }), /Unknown rule/)
  await assert.rejects(timeAction(frame, { ...search, press: 1 }), /Unknown action/)
  await assert.rejects(timeAction(frame, { ...search, ...route }), /Select which press/)
  await assert.rejects(timeAction(frame, { ...search, hold: 100 }), /fit the recording/)
  await assert.rejects(
    timeAction(frame, { ...search, inputs: [{ x: 0, y: 0, ticks: 400 }], through: 330 }),
    /exceeds/,
  )
})
