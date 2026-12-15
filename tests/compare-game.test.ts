import './isolated.js'
import { SignalLog } from '../src/game/signals.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { compareGame, evaluate, openStudio, timeAction } from '../src/sdk.js'
import orchard from '../examples/orchard.json' with { type: 'json' }
import shuttle from '../examples/return-trip.json' with { type: 'json' }
import route from '../examples/replays/return-trip.json' with { type: 'json' }
import beacon from '../examples/beacon-steps.json' with { type: 'json' }
import jump from '../examples/replays/beacon-steps.json' with { type: 'json' }
import tide from '../examples/tide-dial.json' with { type: 'json' }
import ride from '../examples/replays/tide-dial.json' with { type: 'json' }

test('same victory hides different scoring ticks and motion', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Shuttle',
    scene: evaluate(shuttle).scene,
  })
  const result = await studio.call('compare_game', {
    revision,
    ...route,
    against: { backend: 'rapier' },
  })
  assert.equal(result.matched, false)
  assert.equal(result.original.status, 'won')
  assert.equal(result.against.status, 'won')
  assert.equal(result.original.ticks, 892)
  assert.equal(result.against.ticks, 893)
  assert.equal(result.comparedTicks, 892)
  assert.equal(result.firstSignal?.tick, 205)
  assert.deepEqual(result.firstSignal?.against, { rule: 0, decision: 'fired' })
  assert.equal(result.firstOutcome?.original.score, 0)
  assert.equal(result.firstOutcome?.against.score, 1)
  assert.equal(result.firstPose?.name, 'car')
  assert.equal(result.firstPose?.tick, 1)
  assert.ok(result.peaks[0].positionMm.value > 0.6)
  const tolerant = await studio.call('compare_game', {
    revision,
    ...route,
    against: { backend: 'rapier' },
    positionMm: 1,
    maxSignalShift: 3,
  })
  assert.equal(tolerant.signalComparison?.matched, true)
  assert.equal(tolerant.signalComparison?.peakShift, 3)
  assert.equal(tolerant.firstPose, null)
  assert.equal(tolerant.matched, false)
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

test('exact repeatability with a rotating platform and watched rider', async () => {
  const result = await compareGame(evaluate(tide), {
    ...ride,
    against: {},
    watch: ['dial', 'rider', 'dial'],
    positionMm: 0,
    orientationRad: 0,
  })
  assert.equal(result.matched, true)
  assert.equal(result.peaks.length, 2)
  assert.equal(result.comparedTicks, 123)
  assert.deepEqual(result.original, result.against)
})

test('cross-engine timing excludes a native-only motor reversal', async () => {
  const frame = evaluate(shuttle)
  const result = await timeAction(frame, {
    ...route,
    press: 2,
    from: 698,
    through: 701,
    backends: ['native', 'rapier'],
  })
  assert.deepEqual(
    result.levels.map((l) => l.backend),
    ['native', 'rapier'],
  )
  assert.deepEqual(result.levels[0].successful, [{ from: 698, through: 701 }])
  assert.deepEqual(result.shared, [{ from: 698, through: 699 }])
  assert.equal(result.selected, 698)
  assert.ok(result.replay)
  const check = await compareGame(frame, { ...result.replay, against: { backend: 'rapier' } })
  assert.equal(check.original.status, 'won')
  assert.equal(check.against.status, 'won')
})

test('reports a missed jump across step sizes and tracks the longer replay to completion', async () => {
  const pip = beacon.physics.bodies.pip
  const frame = evaluate({
    ...beacon,
    physics: {
      ...beacon.physics,
      bodies: {
        ...beacon.physics.bodies,
        pip: { ...pip, walk: { ...pip.walk, flight: 'semiImplicit' } },
      },
    },
  })
  const inputs = [
    { x: 1, y: 0, ticks: 48 },
    { x: 1, y: 0, ticks: 99, action: true },
  ]
  const result = await compareGame(frame, { inputs, against: { substeps: 4 }, maxSignalShift: 1000 })
  assert.equal(result.signalComparison?.firstMismatch?.reason, 'sequence')
  assert.equal(result.signalComparison?.peakShift, null)
  assert.equal(result.original.status, 'lost')
  assert.equal(result.against.status, 'won')
  assert.equal(result.comparedTicks, Math.min(result.original.ticks, result.against.ticks))
  assert.equal(result.firstPose?.tick, 49)
})

test('all requested engines and resolutions count against the search budget', async () => {
  const frame = evaluate(beacon)
  const opts = { ...jump, from: 57, through: 59, backends: ['rapier' as const], substeps: [1, 4] }
  const result = await timeAction(frame, opts)
  assert.equal(result.levels.length, 4)
  assert.equal(result.selected, 58)
  await assert.rejects(
    timeAction(frame, { ...opts, inputs: [{ x: 1, y: 0, ticks: 600 }], from: 1, through: 100 }),
    /240000/,
  )
  await assert.rejects(compareGame(frame, { ...jump, against: {}, watch: ['ghost'] }), /Unknown entity/)
})

test('solver patches carry through replay, packaging, capture and revision conflict checks', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const frame = evaluate(shuttle)
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Motor',
    scene: frame.scene,
  })
  const changes = { solver: { backend: 'rapier' as const } }
  const trace = await studio.call('trace_game', { revision, ...route, changes, capture: true })
  assert.equal(trace.capture?.replay.tick, 893)
  assert.deepEqual(trace.capture?.changes, changes)
  assert.equal((await studio.call('inspect', {})).revision, revision)
  if (process.env.TEST_CHROME) {
    const { verifyOfflinePlayback } = await import('./offline-win.js')
    const { html } = await studio.call('package_game', { revision, changes, replay: route })
    await verifyOfflinePlayback(t, html)
  }
  await studio.call('edit', { base: revision, label: 'Refine', changes: { solver: { substeps: 4 } } })
  const review = await studio.call('review_edit', { base: revision, changes })
  assert.equal(review.canApply, false)
  assert.deepEqual(review.conflicts, ['/physics'])
  const saved = await studio.call('inspect', {})
  assert.equal(saved.scene.physics?.backend, 'native')
  assert.equal(saved.scene.physics?.substeps, 4)
  assert.deepEqual(saved.scene.physics?.bodies, frame.scene.physics?.bodies)
})

test('angular tolerance is independent of translation and scores', async () => {
  const frame = evaluate(orchard)
  const request = { against: { substeps: 4 }, inputs: [{ x: 1, y: 0, ticks: 24 }], positionMm: 1 }
  const result = await compareGame(frame, request)
  assert.equal(result.firstSignal, null)
  assert.equal(result.firstOutcome, null)
  assert.ok(result.firstPose && result.firstPose.orientationRad > 0.0001)
  assert.equal(result.matched, false)
  const relaxed = await compareGame(frame, { ...request, orientationRad: 0.02 })
  assert.equal(relaxed.matched, true)
  assert.deepEqual(relaxed.peaks, result.peaks)
})

test('native-only settings cannot silently drop the requested comparison', async () => {
  const frame = evaluate({ ...orchard, physics: { ...orchard.physics, contactTiming: 'entry' } })
  const inputs = [{ x: 1, y: 0, ticks: 2 }]
  await assert.rejects(
    compareGame(frame, { inputs, against: { backend: 'rapier' } }),
    /contactTiming requires native/,
  )
  await assert.rejects(
    timeAction(frame, { inputs, from: 1, through: 2, backends: ['rapier'] }),
    /contactTiming requires native/,
  )
})

test('ordered signal matching catches missing, reordered and changed events beyond a trace page', () => {
  const a = new SignalLog(),
    b = new SignalLog()
  for (let i = 1; i <= 2050; i++) {
    a.record(i, { rule: 1, decision: 'once' })
    b.record(i + 1, { rule: 1, decision: 'once' })
  }
  const hit = { tick: 2051, type: 'contact', entity: 'ball', other: 'floor' } as const
  a.record(hit.tick, hit)
  const missing = a.compare(b, 1)
  assert.equal(missing.firstMismatch?.index, 2050)
  assert.equal(missing.firstMismatch?.against, null)
  b.record(hit.tick, { ...hit, other: 'wall' })
  assert.equal(a.compare(b, 1).matched, false)
  a.record(hit.tick, { ...hit, other: 'wall' })
  b.record(hit.tick, hit)
  assert.equal(a.compare(b, 1).firstMismatch?.reason, 'sequence')
  assert.equal(a.compare(b, 0).firstMismatch?.reason, 'timing')
  assert.equal(a.compare(b, 0).peakShift, null)
})

test('a retimed second press exposes a lost win and reversing the comparison exposes a gain', async () => {
  const actionRange = { press: 2, from: 699, through: 700, includeReplay: true }
  for (const backend of ['native', 'rapier'] as const) {
    const frame = evaluate({ ...shuttle, physics: { ...shuttle.physics, backend } })
    const result = await compareGame(frame, {
      ...route,
      actionRange,
      against: { backend: backend === 'native' ? 'rapier' : 'native' },
    })
    assert.equal(result.original.status, 'won')
    assert.equal(result.against.status, 'won')
    const r = result.actionComparison!
    assert.equal(r.tested, 2)
    assert.equal(r.firstMismatch?.start, 700)
    assert.ok(r.replay)
    const replayed = await compareGame(frame, {
      ...r.replay,
      against: { backend: backend === 'native' ? 'rapier' : 'native' },
    })
    assert.equal(replayed.original.status, r.firstMismatch?.original.status)
    assert.equal(replayed.against.status, r.firstMismatch?.against.status)
    assert.deepEqual(r.different, [{ from: 700, through: 700 }])
    assert.deepEqual(backend === 'native' ? r.lostWins : r.gainedWins, r.different)
  }
})

test('action comparison validates conflicts and budgets before running and flags unreachable input', async () => {
  const frame = evaluate(shuttle)
  const query = { ...route, against: {} }
  await assert.rejects(
    compareGame(frame, { ...query, actionRange: { from: 3, through: 5 } }),
    /Select which press/,
  )
  await assert.rejects(
    compareGame(frame, { ...query, actionRange: { press: 1, from: 670, through: 672 } }),
    /conflict/,
  )
  await assert.rejects(
    compareGame(frame, { ...query, actionRange: { press: 1, from: 1, through: 150 } }),
    /240000/,
  )
  const result = await compareGame(frame, {
    ...query,
    actionRange: { press: 1, from: 669, through: 673 },
  })
  assert.equal(result.actionComparison?.tested, 2)
  assert.deepEqual(result.actionComparison?.conflicts, [{ from: 670, through: 672 }])
  const early = evaluate({
    ...beacon,
    game: {
      ...beacon.game,
      rules: [{ on: { type: 'timer', ticks: 2 }, actions: [{ type: 'finish', status: 'won' }] }],
    },
  })
  const r = await compareGame(early, {
    inputs: [{ x: 0, y: 0, ticks: 6 }],
    against: {},
    actionRange: { from: 3, through: 6 },
  })
  assert.deepEqual(r.actionComparison?.unreached, [{ from: 3, through: 6 }])
  assert.equal(r.matched, false)
})
