import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openStudio, openPhysics, refinePhysics } from '../src/sdk.js'
import { verifyOfflineWin } from './offline-win.js'
import dial from '../examples/dial-catch.json' with { type: 'json' }
import game from '../examples/return-trip.json' with { type: 'json' }

const mark = { joint: 'shuttle', metric: 'travelMm', at: 4, direction: 'rising' } as const
const up = { ...mark, sampling: 'substep' } as const
const down = { ...up, direction: 'falling' } as const
const recording = { inputs: [{ ticks: 2, x: 0, y: 0 }] }

function excursion(backend: string, substeps = 8) {
  const { a, b, axis, anchorA } = game.physics.joints.shuttle
  // x(t) = 600t - 18000t². The slider returns to its origin after 1/30 s.
  return evaluate({
    ...game,
    physics: {
      ...game.physics,
      backend,
      dt: substeps / 240,
      substeps,
      gravity: [-36000, 0, 0],
      joints: { shuttle: { type: 'slider', a, b, axis, anchorA } },
      bodies: { ...game.physics.bodies, car: { ...game.physics.bodies.car, velocity: [600, 0, 0] } },
    },
    game: {
      ...game.game,
      goal: 2,
      rules: [
        { on: { type: 'joint', ...mark }, actions: [{ type: 'finish', status: 'lost' }] },
        ...[up, down].map((w) => ({
          on: { type: 'joint', ...w },
          actions: [{ type: 'score', amount: 1 }],
        })),
      ],
    },
  })
}
function dialRotor(backend: string, substeps: number, ccd: boolean) {
  const { hub, hand } = dial.physics.bodies
  return evaluate({
    ...dial,
    game: undefined,
    parts: { ...dial.parts, hand: { ...dial.parts.hand, position: dial.parts.hub.position } },
    physics: {
      backend,
      dt: 1 / 30,
      substeps,
      gravity: [0, 0, 0],
      bodies: { hub, hand: { ...hand, angularVelocity: [0, 0, 150], ccd } },
      joints: { sweep: { type: 'hinge', axis: [0, 0, 1], a: 'hub', b: 'hand' } },
    },
  })
}
for (const backend of ['native', 'rapier']) {
  test(backend + ' solver crossing agrees across game, simulation and refinement', async (t) => {
    const watch = {
      joint: 'sweep',
      metric: 'angleRad',
      at: -3,
      direction: 'rising',
      sampling: 'solver',
    } as const
    const frame = evaluate({
      ...dialRotor(backend, 1, true).scene,
      game: {
        mode: 'sandbox',
        instructions: 'Pass the mark.',
        entities: {},
        player: 'hand',
        goal: 1,
        rules: [{ on: { type: 'joint', ...watch }, actions: [{ type: 'score', amount: 1 }] }],
      },
    })
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Dial',
      scene: frame.scene,
    })
    const stop = { kind: 'joint', ...watch } as const
    const trace = await studio.call('trace_game', { revision, ...recording, stop })
    const sim = await studio.call('simulate', { revision, steps: 2, stop })
    assert.equal(trace.samples.at(-1)!.status, 'won')
    assert.deepEqual(trace.breakpoint, sim.breakpoint)
    const sweep = await studio.call('refine_physics', { revision, steps: 1, jointWatches: [watch] })
    const { levels, firstTiming, comparedTicks, disjointTicks, peakSeparation } = sweep.jointResults![0]
    assert.equal(comparedTicks, 1)
    assert.equal(disjointTicks, 0)
    assert.equal(peakSeparation, null)
    assert.equal(firstTiming!.minSpreadSeconds, 0)
    const idealSeconds = (2 * Math.PI - 3) / 150
    assert.ok(
      firstTiming!.windows.every((w) => w.fromSeconds < idealSeconds && idealSeconds <= w.toSeconds),
    )
    assert.deepEqual(trace.breakpoint, { kind: 'joint', ...levels[0].first })
    const expected = (2 * Math.PI - 3) / 5
    for (const { first, substeps } of levels) {
      assert.ok(first && first.fromFraction !== undefined && first.fraction !== undefined)
      assert.ok(first.fromFraction < expected && expected <= first.fraction)
      assert.equal(first.substep, Math.ceil(expected * substeps))
    }
    if (process.env.TEST_CHROME) await verifyOfflineWin(t, frame, recording)
  })
  test(backend + ' solver watch resolves direction inside a single authored interval', async (t) => {
    const frame = dialRotor(backend, 1, true)
    const watch = {
      joint: 'sweep',
      metric: 'angleRad',
      direction: 'rising',
      sampling: 'solver',
      at: -3,
    } as const
    const world = await openPhysics(frame, {
      jointWatches: [
        watch,
        { ...watch, sampling: 'substep' },
        { ...watch, sampling: 'tick' },
        { ...watch, direction: 'falling', at: -1 },
        { ...watch, at: 4.95 - 2 * Math.PI },
      ],
    })
    t.after(() => world.free())
    const reference = await openPhysics(frame)
    t.after(() => reference.free())
    world.step()
    reference.step()
    assert.deepEqual(world.jointState(), reference.jointState())
    assert.equal(world.jointCrossing(1), undefined)
    assert.equal(world.jointCrossing(2), undefined)
    assert.equal(world.jointCrossing(3), undefined)
    const hit = world.jointCrossing(0)!
    assert.equal(hit.substep, 1)
    assert.ok(hit.subdivision! > 1)
    const expected = (2 * Math.PI - 3) / 5
    assert.ok(hit.fromFraction! < expected && expected <= hit.fraction!, JSON.stringify(hit))
    assert.ok(hit.fraction! < 1)
    assert.ok(world.jointCrossing(4)!.fraction! > hit.fraction!)
    world.step()
    assert.equal(world.jointCrossing(4), undefined)
  })
  test(backend + ' substeps track forward rotation across the hinge seam', async (t) => {
    const rotor = dialRotor(backend, 8, false)
    // 5 radians per tick. Endpoint-only unwrapping would infer a backward turn.
    const watch = {
      joint: 'sweep',
      metric: 'angleRad',
      direction: 'rising',
      sampling: 'substep',
      at: -3,
    } as const
    const world = await openPhysics(rotor, {
      jointWatches: [watch, { ...watch, at: 1 }, { ...watch, direction: 'falling', at: -1 }],
    })
    t.after(() => world.free())
    world.step()
    assert.ok(Math.abs(world.jointState().sweep.angleRad! - (5 - 2 * Math.PI)) < 0.005)
    const seam = world.jointCrossing(0)!
    assert.equal(seam.substep, 6)
    assert.ok(seam.previous > 3 && seam.value < 0 && seam.value > -3)
    assert.equal(world.jointCrossing(1)?.substep, 2)
    assert.equal(world.jointCrossing(2), undefined)
  })

  test(
    backend + ' detects both directions inside a tick and matches eight independent steps',
    async (t) => {
      const frame = excursion(backend)
      const world = await openPhysics(frame, { jointWatches: [up, down, mark] })
      t.after(() => world.free())
      const reference = await openPhysics(excursion(backend, 1))
      t.after(() => reference.free())
      const positions = [reference.jointState().shuttle.travelMm!]
      for (let i = 0; i < 8; i++) {
        reference.step()
        positions.push(reference.jointState().shuttle.travelMm!)
      }
      assert.equal(world.jointCrossing(0), undefined)
      world.step()
      assert.deepEqual(world.jointState(), reference.jointState())
      assert.equal(world.jointCrossing(2), undefined)
      for (const [index, n] of [3, 6].entries()) {
        const hit = world.jointCrossing(index)!
        assert.equal(hit.substep, n)
        assert.equal(hit.previous, positions[n - 1])
        assert.equal(hit.value, positions[n])
        hit.value = 77
        assert.equal(world.jointCrossing(index)!.value, positions[n])
      }
      world.step()
      assert.equal(world.jointCrossing(0), undefined)
      assert.equal(world.jointCrossing(1), undefined)
    },
  )
  test(backend + ' game rules and sparse stops agree and commit the whole tick', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Excursion',
      scene: excursion(backend).scene,
    })
    const sweep = await studio.call('refine_physics', {
      revision,
      steps: 1,
      jointWatches: [up, down, mark],
    })
    const [outbound, inbound, coarseOnly] = sweep.jointResults!
    assert.deepEqual(outbound.firstMismatch, { tick: 1, presentAt: [2, 4, 8] })
    assert.equal(inbound.mismatchTicks, 1)
    assert.equal(outbound.levels.at(-1)?.first?.substep, 3)
    assert.equal(inbound.levels.at(-1)?.first?.substep, 6)
    assert.equal(coarseOnly.mismatchTicks, 0)
    assert.ok(coarseOnly.levels.every((x) => !x.first && !x.matchedTicks))
    const stop = { kind: 'joint', ...up } as const
    const sim = await studio.call('simulate', { revision, steps: 2, stride: 5, stop })
    const trace = await studio.call('trace_game', { revision, ...recording, stride: 5, stop })
    assert.deepEqual(trace.breakpoint, sim.breakpoint)
    assert.ok(trace.breakpoint?.kind === 'joint')
    assert.equal(trace.breakpoint.substep, 3)
    assert.equal(trace.breakpoint.tick, 1)
    assert.equal(trace.samples.at(-1)!.status, 'won')
    assert.equal(trace.samples.at(-1)!.score, 2)
    assert.ok(trace.samples.at(-1)!.joints!.shuttle.travelMm! < 4)
    assert.deepEqual(
      trace.timeline.flatMap((e) => (e.kind === 'rule' ? [e.crossing?.substep] : [])),
      [3, 6],
    )
    assert.equal(trace.rules[0].fired, 0)
    const coarse = await studio.call('simulate', {
      revision,
      steps: 1,
      stop: { kind: 'joint', ...mark },
    })
    assert.equal(coarse.breakpoint, null)
    assert.deepEqual(sim.frames.at(-1), coarse.frames.at(-1))
    const replay = await studio.call('trace_game', { revision, ...recording, stride: 5 })
    assert.deepEqual(replay.samples, trace.samples)
    assert.deepEqual(replay.timeline, trace.timeline)
  })
  test(
    backend + ' offline rules capture a complete excursion between tick endpoints',
    { skip: !process.env.TEST_CHROME },
    async (t) => verifyOfflineWin(t, excursion(backend), recording),
  )
}

test('motor timing drift is visible even when every resolution agrees on the tick', async () => {
  const frame = evaluate({ ...game, physics: { ...game.physics, backend: 'native', dt: 1 / 30 } })
  const watch = { ...mark, at: 6, sampling: 'solver' } as const
  const result = await refinePhysics(frame, 10, [
    watch,
    { ...watch, sampling: 'substep' },
    { ...watch, sampling: 'tick' },
    { ...watch, at: 1 },
    { ...watch, at: 1, sampling: 'tick' },
    { ...watch, at: 75 },
  ])
  const [solver, authored, coarse, shifted, touching, absent] = result.jointResults!
  assert.equal(solver.mismatchTicks, 0)
  assert.equal(solver.comparedTicks, 1)
  assert.equal(solver.disjointTicks, 1)
  assert.deepEqual(solver.peakSeparation, { tick: 7, ...solver.firstTiming })
  assert.equal(solver.firstTiming!.minSpreadSeconds, 1 / 120)
  assert.equal(solver.firstTiming!.maxSpreadSeconds, 7 / 240)
  assert.deepEqual(solver.firstTiming!.separated, { earlierSubsteps: 8, laterSubsteps: 1 })
  assert.deepEqual(authored.firstTiming!.separated, { earlierSubsteps: 8, laterSubsteps: 2 })
  assert.equal(coarse.disjointTicks, 0)
  assert.equal(coarse.firstTiming!.maxSpreadSeconds, 1 / 30)
  assert.equal(shifted.mismatchTicks, 2)
  assert.equal(shifted.firstTiming!.minSpreadSeconds, 0.0125)
  assert.equal(shifted.disjointTicks, 0)
  assert.equal(touching.firstTiming!.minSpreadSeconds, 0)
  assert.equal(touching.firstTiming!.separated, undefined)
  assert.equal(absent.firstTiming, null)
  assert.equal(absent.comparedTicks, 0)
})
