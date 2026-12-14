import './isolated.js'
import { bentImpacts } from '../verification/bent.js'
import { chainImpacts } from '../verification/chains.js'
import { impactChain } from '../examples/impact-chain.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openStudio, sceneSchema } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import { incompatibleSupports } from '../examples/incompatible-supports.js'
import stress from '../examples/contact-stress.json' with { type: 'json' }

const stop = { kind: 'violation' } as const
const inputs = [{ x: 0, y: 0, ticks: 12 }]
test('simulation and sandbox stop on the same failed subdivision and capture the completed tick', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Incompatible supports',
    scene: incompatibleSupports,
  })
  const args = { revision, steps: 12, stride: 12, observe: ['middle'] }
  const run = await studio.call('simulate', { ...args, stop, profile: true, capture: true })
  const hit = run.breakpoint
  assert.ok(hit?.kind === 'violation')
  assert.deepEqual([hit.tick, hit.substep, hit.subdivision], [3, 2, 1])
  assert.deepEqual(hit.pair, ['middle', 'left'])
  assert.equal(hit.metric, 'normalSpeed')
  assert.ok(hit.error! > hit.tolerance!)
  assert.ok(run.profile!.diagnostics!.velocityLimitHits > 0)
  assert.equal(run.profile!.diagnostics!.normalBlocks, 0)
  assert.deepEqual(run.impactAudit, run.profile!.diagnostics!.impacts)
  assert.equal(run.capture!.simulation.tick, hit.tick)
  assert.equal(run.capture!.revision, revision)
  assert.deepEqual(
    run.frames.map((f) => f.step),
    [0, 3],
  )
  const full = await studio.call('simulate', { ...args, stride: 1 })
  assert.equal(full.impactAudit, undefined)
  assert.deepEqual(run.frames.at(-1), full.frames[hit.tick])
  const trace = await studio.call('trace_game', {
    revision,
    inputs,
    stop,
    stride: 12,
    observe: args.observe,
  })
  assert.deepEqual(trace.breakpoint, hit)
  assert.deepEqual(trace.impactAudit, run.impactAudit)
  assert.deepEqual(
    trace.samples.map((f) => f.tick),
    [0, 3],
  )
  assert.deepEqual(trace.samples.at(-1)!.motion, run.frames.at(-1)!.motion)
  await assert.rejects(
    studio.call('simulate', { ...args, stop, backend: 'rapier' }),
    /require native physics/,
  )
  const rapier = await studio.call('replace', {
    base: revision,
    label: 'Rapier',
    scene: sceneSchema.parse({ ...stress, physics: { ...stress.physics, backend: 'rapier' } }),
  })
  await assert.rejects(
    studio.call('trace_game', { revision: rapier.revision, inputs, stop }),
    /require native physics/,
  )
})

test('coupled frictionless impacts converge to the simultaneous elastic solution', async () => {
  for (const count of [4, 8, 16, 32, 65, 66, 128, 256, 512]) {
    const { frame, keys } = impactChain(count)
    const run = await simulate(frame, 6, 6, { stop, observe: keys, profile: true })
    if (count >= 65) {
      const diagnostics = run.profile!.diagnostics!
      assert.equal(diagnostics.peakFactorEntries, 2 * count - 3)
      assert.equal(diagnostics.velocityLimitHits, 0)
    }
    assert.equal(run.breakpoint, null)
    assert.equal(run.impactAudit!.violations, 0)
    assert.ok(run.impactAudit!.coupled > 0)
    assert.equal(run.frames.at(-1)!.step, 6)
    const end = run.frames.at(-1)!.motion!
    // First contact separates at 120 mm/s, all followers have equal
    // velocity, and total momentum stays 120 kg mm/s.
    for (const [i, key] of keys.entries()) {
      const expected = 240 / count - (i === 0 ? 120 : 0)
      assert.ok(Math.abs(end[key].velocityMmS[0] - expected) < 1e-7)
    }
  }
})

test('a light body between heavy bodies satisfies all rebound targets in simulation and replay', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Mass ratio',
    scene: sceneSchema.parse(stress),
  })
  const observe = ['left', 'middle', 'right']
  const result = await studio.call('simulate', {
    revision,
    steps: 12,
    stride: 12,
    observe,
    profile: true,
    stop,
  })
  assert.equal(result.breakpoint, null)
  assert.equal(result.profile!.diagnostics!.normalBlocks, 1)
  assert.equal(result.profile!.diagnostics!.velocityLimitHits, 0)
  assert.equal(result.impactAudit!.violations, 0)
  const trace = await studio.call('trace_game', { revision, inputs, observe, stop, stride: 12 })
  assert.equal(trace.breakpoint, null)
  assert.deepEqual(trace.impactAudit, result.impactAudit)
  const motion = result.frames.at(-1)!.motion!
  assert.deepEqual(trace.samples.at(-1)!.motion, motion)
  const velocity = 240 / (2 + stress.physics.bodies.middle.mass)
  for (const name of observe) {
    const expected = velocity - (name === 'left' ? 120 : 0)
    assert.ok(Math.abs(motion[name].velocityMmS[0] - expected) < 1e-8)
  }
})

test('mass sweep preserves rebound speed through large opposing impulse cancellations', async () => {
  for (let exponent = 0; exponent <= 9; exponent++)
    for (const restitution of [0, 1 / 3, 2 / 3, 1])
      for (const axis of [0, 1, 2])
        for (const reverse of [false, true]) {
          const ratio = 10 ** exponent
          const parts: Record<string, unknown> = {},
            bodies: Record<string, unknown> = {}
          const names = ['left', 'middle', 'right'] as const
          const observe = names.map((name, i) => {
            const id = 'p' + (reverse ? 2 - i : i) + name
            const position = [0, 0, 0],
              velocity = [0, 0, 0]
            position[axis] = stress.parts[name].position[0]
            velocity[axis] = i === 0 ? 120 : 0
            parts[id] = { ...stress.parts[name], position }
            bodies[id] = {
              ...stress.physics.bodies[name],
              mass: i === 1 ? 1 / ratio : 1,
              restitution,
              velocity,
            }
            return id
          })
          const frame = evaluate({
            ...stress,
            game: undefined,
            parts,
            physics: { ...stress.physics, bodies },
          })
          const result = await simulate(frame, 4, 4, { stop, profile: true, observe })
          const label = JSON.stringify({ ratio, restitution, axis, reverse })
          assert.equal(result.breakpoint, null, label)
          assert.equal(result.profile!.diagnostics!.velocityLimitHits, 0, label)
          const follower = (120 * (1 + restitution)) / (2 + 1 / ratio)
          for (const [i, id] of observe.entries()) {
            const expected = follower - (i === 0 ? 120 * restitution : 0)
            assert.ok(
              Math.abs(result.frames.at(-1)!.motion![id].velocityMmS[axis] - expected) < 1e-8,
              label,
            )
          }
        }
})

test('chains with friction retain elastic axial speed while sticking or sliding', async () => {
  for await (const { count, spin, keys, run, end } of chainImpacts()) {
    assert.equal(run.breakpoint, null)
    assert.equal(run.impactAudit!.violations, 0)
    const stats = run.profile!.diagnostics!
    assert.equal(stats.velocityLimitHits, 0)
    assert.equal(stats.normalBlocks, 1)
    for (const [i, key] of keys.entries()) {
      assert.ok(Math.abs(end[key].velocityMmS[0] - (240 / count - (i ? 0 : 120))) < 1e-9)
    }
    const a = end.ball0,
      b = end.ball1
    const slip = a.velocityMmS[1] - b.velocityMmS[1] + a.spinRadS[2] + b.spinRadS[2]
    if (spin === 900) {
      // Normal impulse equals the striker's loss of axial speed. At
      // positive slip the tangential impulse saturates the new disk.
      const cap = 0.5 * (120 - a.velocityMmS[0])
      assert.ok(slip > 0)
      assert.ok(Math.abs(a.velocityMmS[1] + cap) < 1e-9)
      assert.ok(Math.abs(a.spinRadS[2] - (spin - 2.5 * cap)) < 1e-9)
    } else assert.ok(Math.abs(slip) < 1e-9)
  }
})

test('bent chains solve coupled rebound, slip and rotation through a 1000:1 mass ratio', async () => {
  for (const spin of [0, 100])
    for await (const { p, q, m, run, end } of bentImpacts(spin)) {
      const label = JSON.stringify({ p, q, m, spin })
      assert.equal(run.breakpoint, null, label)
      assert.equal(run.profile!.diagnostics!.frictionBlocks, 1, label)
      assert.equal(run.profile!.diagnostics!.velocityLimitHits, 0, label)
      assert.equal(run.impactAudit!.violations, 0, label)
      const { left, middle, right } = end
      assert.ok(Math.abs(middle.velocityMmS[0] - left.velocityMmS[0] - 120) < 1e-8, label)
      const closing =
        p * (right.velocityMmS[0] - middle.velocityMmS[0]) +
        q * (right.velocityMmS[1] - middle.velocityMmS[1])
      assert.ok(Math.abs(closing) < 1e-7, label)
      assert.ok(Math.abs(middle.spinRadS[2]) > 1, label)
      if (spin) assert.ok(Math.abs(middle.velocityMmS[2]) > 1e-4, label)
    }
})

test('bent impact sweep preserves contact balances through four mass ratios', async () => {
  const coefficients = [0.2, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 40]
  for (const mass of [0.1, 0.01, 0.001, 0.0001])
    for (const spin of [0, 100, -500])
      for await (const { run, p, q, m } of bentImpacts(spin, mass, coefficients)) {
        const label = JSON.stringify({ mass, spin, p, q, m })
        assert.equal(run.breakpoint, null, label)
        assert.equal(run.profile!.diagnostics!.velocityLimitHits, 0, label)
        assert.equal(run.impactAudit!.violations, 0, label)
        assert.ok(run.impactAudit!.coupled >= 2, label)
      }
})

test('bent friction chains transmit the strike in either contact order with bounded matrix storage', async () => {
  for (const count of [26, 64, 128, 512])
    for (const bend of [1, count / 2, count - 2])
      for (const spin of [0, 900])
        for (const mu of [0.01, 0.1, 0.5]) {
          let reference: number[] | undefined
          for (const reverse of [false, true]) {
            const { frame, keys } = impactChain(count, mu, spin, bend, reverse)
            const run = await simulate(frame, 3, 3, { stop, observe: keys, profile: true })
            const label = JSON.stringify({ count, bend, spin, mu, reverse })
            assert.equal(run.breakpoint, null, label)
            assert.equal(run.impactAudit!.violations, 0, label)
            const stats = run.profile!.diagnostics!
            assert.equal(stats.velocityLimitHits, 0, label)
            assert.equal(stats.frictionBlocks, 1, label)
            assert.equal(stats.frictionBudgetHits, 0, label)
            assert.ok(
              stats.peakFrictionEntries > 0 && stats.peakFrictionEntries <= 75 * (count - 1),
              label,
            )
            const end = run.frames.at(-1)!.motion!
            assert.ok(end[keys.at(-1)!].velocityMmS[0] > 0, label)
            const values = keys.flatMap((key) => [...end[key].velocityMmS, ...end[key].spinRadS])
            if (reference)
              for (const [i, x] of values.entries()) assert.ok(Math.abs(x - reference[i]) < 1e-8, label)
            reference = values
          }
        }
})
