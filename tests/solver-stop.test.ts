import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openStudio, openPhysics, type SolverStop } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import { incompatibleSupports } from '../examples/incompatible-supports.js'
import { conflictingMounts, jointImpact } from '../examples/joint-stress.js'

const stop = { kind: 'solver', metric: 'velocityLimitHits', atLeast: 1 } as const satisfies SolverStop

test('solver thresholds retain the first substep and capture the completed tick in simulation and replay', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Opposed supports',
    scene: incompatibleSupports,
  })
  const inputs = [{ x: 0, y: 0, ticks: 12 }]
  for (const atLeast of [1, 2]) {
    const args = { revision, stride: 12, observe: ['middle'], capture: true, stop: { ...stop, atLeast } }
    const run = await studio.call('simulate', { ...args, steps: 12 })
    const trace = await studio.call('trace_game', { ...args, inputs })
    const hit = run.breakpoint
    assert.ok(hit?.kind === 'solver')
    assert.equal(hit.tick, atLeast === 1 ? 3 : 4)
    assert.equal(hit.substep, atLeast === 1 ? 2 : 1)
    assert.equal(hit.previous, atLeast - 1)
    assert.ok(hit.value >= atLeast)
    assert.deepEqual(trace.breakpoint, hit)
    assert.deepEqual(trace.solverCounter, run.solverCounter)
    assert.equal(run.solverCounter!.metric, stop.metric)
    if (atLeast === 2) assert.ok(run.solverCounter!.value > hit.value)
    assert.deepEqual(
      run.frames.map((f) => f.step),
      [0, hit.tick],
    )
    assert.deepEqual(
      trace.samples.map((f) => f.tick),
      [0, hit.tick],
    )
    assert.deepEqual(trace.samples.at(-1)!.motion, run.frames.at(-1)!.motion)
    assert.equal(run.capture!.simulation.tick, hit.tick)
    assert.equal(trace.capture!.replay.tick, hit.tick)
    assert.equal(run.impactAudit, undefined)
    assert.equal(trace.impactAudit, undefined)
  }
  const args = { revision, steps: 12, stop }
  await assert.rejects(studio.call('simulate', { ...args, backend: 'rapier' }), /require native physics/)
  await assert.rejects(
    studio.call('simulate', { ...args, stop: { ...stop, metric: 'motorExtraSteps' } }),
    /available counter/,
  )
  for (const atLeast of [0, 0.5])
    await assert.rejects(studio.call('simulate', { ...args, stop: { ...stop, atLeast } }))
})

test('the live world retains the first solver hit without changing physics', async (t) => {
  const frame = evaluate(incompatibleSupports)
  const world = await openPhysics(frame, { solverStop: stop })
  t.after(() => world.free())
  const baseline = await openPhysics(frame)
  t.after(() => baseline.free())
  for (let tick = 1; tick <= 5; tick++) {
    world.step()
    baseline.step()
    assert.deepEqual(world.motion('middle'), baseline.motion('middle'))
    assert.deepEqual(world.diagnostics(), baseline.diagnostics())
    assert.equal(baseline.solverHit(), null)
    const hit = world.solverHit()
    assert.deepEqual(hit, tick < 3 ? null : { ...stop, tick: 3, substep: 2, previous: 0, value: 1 })
    if (hit) hit.value = 99
  }
})

test('a rejected friction matrix is distinct from an allocated peak', async () => {
  const scene = jointImpact({ friction: 0.5, sideSpeed: -30 })
  const joints = scene.physics!.joints!
  for (let i = 0; i < 13; i++) joints['parallel' + i] = { ...joints.first }
  const frame = evaluate(scene)
  const run = await simulate(frame, 1, 1, { stop: { ...stop, metric: 'frictionBudgetHits' } })
  assert.ok(run.breakpoint?.kind === 'solver' && run.breakpoint.value > 0)
  const peak = await simulate(frame, 1, 1, { stop: { ...stop, metric: 'peakFrictionEntries' } })
  assert.equal(peak.breakpoint, null)
  assert.deepEqual(peak.solverCounter, { metric: 'peakFrictionEntries', value: 0 })
  const sparse = await simulate(evaluate(jointImpact({ friction: 0.5, sideSpeed: -30 })), 1, 1, {
    stop: { ...stop, metric: 'peakFrictionEntries' },
    profile: true,
  })
  assert.ok(sparse.breakpoint?.kind === 'solver')
  assert.equal(sparse.breakpoint.value, sparse.profile!.diagnostics!.peakFrictionEntries)
})

test('projection limits identify overconstrained mounts at the first unresolved substep', async () => {
  const run = await simulate(evaluate(conflictingMounts()), 12, 12, {
    stop: { kind: 'solver', metric: 'jointProjectionLimitHits', atLeast: 1 },
  })
  assert.deepEqual(run.breakpoint, {
    kind: 'solver',
    metric: 'jointProjectionLimitHits',
    atLeast: 1,
    previous: 0,
    value: 1,
    tick: 3,
    substep: 1,
  })
  assert.equal(run.solverCounter?.value, 2)
})
