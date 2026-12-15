import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { conflictingMounts, jointStress } from '../examples/joint-stress.js'
import { evaluate, openStudio, openPhysics, verifyJointSolves, type JointSolve } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import { Quaternion, Vector3 } from 'three'
import { jointRotationError } from '../src/physics/joints.js'
import rotor from '../examples/weighted-rotor.json' with { type: 'json' }

const stop = { kind: 'jointResidual', metric: 'linearMmS', atLeast: 0.01 } as const

test('isolated locked chain shares the pulse without differential drift', async (t) => {
  const samples: JointSolve[] = []
  const w = await openPhysics(evaluate(jointStress('fixed', 5)), {
    jointResiduals: true,
    onJointSolve: (s) => samples.push(s),
  })
  t.after(() => w.free())
  const names = ['left', 'middle', 'right']
  const start = names.map((n) => w.motion(n).centerMm[0])
  for (let tick = 1; tick <= 6; tick++) {
    w.step()
    const speed = tick < 3 ? 0 : (1000 * w.dt) / 2.001
    for (const [i, n] of names.entries()) {
      const m = w.motion(n)
      assert.ok(Math.abs(m.velocityMmS[0] - speed) < 1e-9)
      assert.ok(Math.abs(m.centerMm[0] - start[i] - speed * (tick - 2.5) * w.dt) < 1e-9)
    }
  }
  const peaks = w.jointResiduals!.summary()
  assert.equal(peaks.checked, 24)
  assert.ok(peaks.linearMmS!.value < 1e-9)
  assert.ok(peaks.angularRadS!.value < 1e-9)
  if (process.env.TEST_LEAN) {
    assert.ok(samples.length)
    const result = await verifyJointSolves(samples)
    assert.equal(result.status, 'verified', JSON.stringify(result))
  }
})

test('simulation and game replay identify the same conflicting mounts before the stride', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Joint stress',
    scene: conflictingMounts(),
  })
  const args = { revision, stride: 12, observe: ['middle'], stop }
  const run = await studio.call('simulate', { ...args, steps: 12, capture: true })
  const hit = run.breakpoint
  assert.ok(hit?.kind === 'jointResidual')
  assert.deepEqual(
    [hit.tick, hit.substep, hit.subdivision, hit.fraction, hit.joint],
    [3, 1, 1, 0.5, 'first'],
  )
  assert.ok(Math.abs(hit.value - 12) < 1e-9)
  assert.equal(run.capture!.simulation.tick, 3)
  assert.deepEqual(
    run.frames.map((f) => f.step),
    [0, 3],
  )
  const trace = await studio.call('trace_game', { ...args, inputs: [{ x: 0, y: 0, ticks: 12 }] })
  assert.deepEqual(trace.breakpoint, hit)
  assert.deepEqual(trace.jointResiduals, run.jointResiduals)
  assert.deepEqual(trace.samples.at(-1)!.motion, run.frames.at(-1)!.motion)
  assert.ok(Math.abs(run.jointResiduals!.linearMmS!.value - 12) < 1e-9)
  await assert.rejects(
    studio.call('simulate', { ...args, steps: 1, stop: { ...stop, joint: 'missing' } }),
    /Unknown joint/,
  )
})

test('integrated slider arrests spin about a locked axis', async () => {
  const run = await simulate(evaluate(jointStress('exponential', 5)), 2, 1, { profile: true })
  assert.ok(run.jointResiduals!.angularRadS!.value < 1e-9)
})

test('angular breakpoints respect joint selection', async () => {
  const frame = evaluate(conflictingMounts('angular'))
  const angular = { ...stop, metric: 'angularRadS' } as const
  const run = await simulate(frame, 4, 1, { stop: angular })
  assert.ok(run.breakpoint?.kind === 'jointResidual' && run.breakpoint.value > 4)
  const other = await simulate(frame, 4, 1, { stop: { ...angular, joint: 'second' } })
  assert.equal(other.breakpoint, null)
  assert.equal(other.jointResiduals!.checked, 8)
})

for (const mount of ['slider', 'boundary', 'exponential', 'sustained', 'redundant'] as const)
  test(mount + ' keeps transverse motion locked', async () => {
    const run = await simulate(evaluate(jointStress(mount)), 4, 1, { profile: true, stop })
    assert.equal(run.breakpoint, null)
    assert.ok(run.jointResiduals!.linearMmS!.value < 1e-9)
  })

test('transverse load produces rigid rotation independently of joint order', async (t) => {
  const scene = jointStress()
  const physics = scene.physics!
  physics.forces![0].newtons = [0, 1, 0]
  const { first, second } = physics.joints!
  const names = ['left', 'middle', 'right']
  for (const joints of [
    { first, second },
    { second, first },
  ]) {
    const w = await openPhysics(evaluate({ ...scene, physics: { ...physics, joints } }), {
      jointResiduals: true,
    })
    t.after(() => w.free())
    for (let i = 0; i < 3; i++) w.step()
    const [a, b, c] = names.map((name) => w.motion(name))
    const omega = a.spinRadS[2]
    assert.ok(omega < -1)
    assert.ok(
      Math.abs(a.velocityMmS[1] + 0.001 * b.velocityMmS[1] + c.velocityMmS[1] - 1000 * w.dt) < 1e-9,
    )
    for (const other of [b, c]) {
      assert.ok(Math.abs(other.spinRadS[2] - omega) < 1e-9)
      const dx = other.centerMm[0] - a.centerMm[0]
      const dy = other.centerMm[1] - a.centerMm[1]
      assert.ok(Math.abs(Math.hypot(dx, dy) - (other === b ? 5 : 7)) < 1e-9)
      assert.ok(Math.abs(other.velocityMmS[0] - a.velocityMmS[0] + omega * dy) < 1e-9)
      assert.ok(Math.abs(other.velocityMmS[1] - a.velocityMmS[1] - omega * dx) < 1e-9)
    }
  }
})

for (const sign of [1, -1]) {
  test(
    'slider reaches, holds and leaves the ' + (sign === 1 ? 'lower' : 'upper') + ' stop',
    async (t) => {
      const scene = jointStress('slider')
      const physics = scene.physics!
      const joint = physics.joints!.first
      assert.ok(joint.type === 'slider')
      joint.axis = [1, 0, 0]
      joint.limits = sign === 1 ? [-0.01, 1] : [-1, 0.01]
      const force = physics.forces![0]
      force.newtons = [sign, 0, 0]
      physics.forces!.push({ ...force, start: 5, end: 5, newtons: [-sign, 0, 0] })
      const samples: JointSolve[] = []
      const w = await openPhysics(evaluate(scene), {
        jointResiduals: true,
        onJointSolve: (s) => samples.push(s),
      })
      t.after(() => w.free())
      const v = (sign * 1000 * w.dt) / 2.001
      for (let tick = 1; tick <= 5; tick++) {
        w.step()
        if (tick < 3) continue
        const [a, b, c] = ['left', 'middle', 'right'].map((name) => w.motion(name))
        const travel = b.centerMm[0] - a.centerMm[0] - 5
        const release = tick === 5 ? sign * 1000 * w.dt : 0
        assert.ok(Math.abs(travel + sign * 0.01 - (release * w.dt) / 2) < 1e-9)
        assert.ok(Math.abs(a.velocityMmS[0] - v + release) < 1e-9)
        for (const other of [b, c]) assert.ok(Math.abs(other.velocityMmS[0] - v) < 1e-9)
      }
      assert.ok(w.jointResiduals!.summary().linearMmS!.value < 1e-9)
      assert.ok(samples.some((s) => sign * s.joints[0].limit > 0))
      assert.equal(samples.at(-1)!.joints[0].limit, 0)
      if (process.env.TEST_LEAN) {
        const proof = await verifyJointSolves(samples)
        assert.equal(proof.status, 'verified', JSON.stringify(proof))
      }
    },
  )
}

test('a hinge at a stop transfers spin only in the blocked direction', async (t) => {
  for (const blocked of [true, false]) {
    const scene = jointStress('boundary', 5)
    const physics = scene.physics!
    const first = physics.joints!.first
    assert.ok(first.type === 'slider')
    physics.joints!.first = {
      ...first,
      type: 'hinge',
      axis: [1, 0, 0],
      limits: blocked ? [0, 1] : [-1, 0],
    }
    const w = await openPhysics(evaluate(scene), { jointResiduals: true })
    t.after(() => w.free())
    w.step()
    for (const n of ['left', 'middle', 'right']) {
      const expected = blocked ? 5 / 2.001 : n === 'left' ? 5 : 0
      assert.ok(Math.abs(w.motion(n).spinRadS[0] - expected) < 1e-9)
    }
    assert.ok(w.jointResiduals!.summary().angularRadS!.value < 1e-9)
  }
})

test('axial excess alone triggers the breakpoint with a slider at its stop', async () => {
  const scene = conflictingMounts('axial')
  const run = await simulate(evaluate(scene), 4, 1, { stop })
  assert.ok(run.breakpoint?.kind === 'jointResidual' && run.breakpoint.joint === 'first')
  assert.equal(run.breakpoint.tick, 3)
})

test('a joint breakpoint needs the native solver', async () => {
  const scene = jointStress()
  scene.physics!.backend = 'rapier'
  await assert.rejects(simulate(evaluate(scene), 1, 1, { stop }), /require native joints/)
})

for (const mode of ['motor', 'predictive', 'exponential', 'sustained', 'redundant'] as const)
  test(mode + ' slider stays on the stop under axial load', async (t) => {
    const scene = jointStress(mode)
    const first = scene.physics!.joints!.first
    assert.ok(first.type === 'slider')
    first.axis = [1, 0, 0]
    const w = await openPhysics(evaluate(scene), { jointResiduals: true })
    t.after(() => w.free())
    for (let i = 0; i < 3; i++) w.step()
    for (const n of ['left', 'middle', 'right'])
      assert.ok(Math.abs(w.motion(n).velocityMmS[0] - (1000 * w.dt) / 2.001) < 1e-9)
    assert.ok(w.jointResiduals!.summary().linearMmS!.value < 1e-9)
  })

test('linked motor follows the implicit drive law and both effort caps', async (t) => {
  const samples: JointSolve[] = []
  for (const target of [10, -10, 10000, -10000]) {
    const scene = jointStress('motor')
    const first = scene.physics!.joints!.first
    assert.ok(first.type === 'slider')
    first.axis = [1, 0, 0]
    first.limits = [-1, 1]
    first.motor = { velocity: target, damping: 60, maxEffort: 100 }
    const w = await openPhysics(evaluate(scene), { onJointSolve: (s) => samples.push(s) })
    t.after(() => w.free())
    w.step()
    // The drive uses the two mount masses. The distal body also moves,
    // so the resulting speed depends on the whole payload.
    const h = w.dt / 2,
      gain = (h * 60) / (1 + 1 / 0.001),
      response = 1 + 1 / 1.001
    let impulse = 0
    for (const s of samples.slice(-2)) {
      const demand = (gain * (target - response * impulse)) / (1 + gain * response)
      const change = Math.max(-100 * h, Math.min(100 * h, demand))
      assert.ok(Math.abs(s.joints[0].drive - change) < 1e-10)
      impulse += change
    }
    assert.ok(Math.abs(w.motion('left').velocityMmS[0] + impulse) < 1e-10)
    for (const n of ['middle', 'right'])
      assert.ok(Math.abs(w.motion(n).velocityMmS[0] - impulse / 1.001) < 1e-10)
  }
  if (process.env.TEST_LEAN) {
    const proof = await verifyJointSolves(samples)
    assert.equal(proof.status, 'verified', JSON.stringify(proof))
  }
})

test('linked integrated drives certify the final cap transition and stop response', async (t) => {
  const samples: JointSolve[] = []
  for (const [mode, velocity, force, maxEffort] of [
    ['exponential', 0, 1, 100],
    ['sustained', 15, 3, 1],
    ['exponential', 17, -3, 1],
    ['exponential', -20, 0, 1],
  ] as const) {
    const scene = jointStress(mode)
    const first = scene.physics!.joints!.first
    assert.ok(first.type === 'slider' && first.motor && 'velocity' in first.motor)
    first.axis = [1, 0, 0]
    first.motor.velocity = velocity
    first.motor.maxEffort = maxEffort
    if (velocity) first.limits = [-1, 1]
    scene.physics!.forces![0].newtons = [force, 0, 0]
    const w = await openPhysics(evaluate(scene), {
      onJointSolve: (s) => samples.push(s),
      jointResiduals: true,
    })
    t.after(() => w.free())
    for (let i = 0; i < 3; i++) w.step()
    assert.ok(w.jointResiduals!.summary().linearMmS!.value < 1e-9)
  }
  const transition = samples.find((s) => {
    const p = s.joints[0].control!.exponential!
    return p.leading > 0 && p.leading < s.seconds
  })
  assert.ok(transition)
  assert.ok(samples.some((s) => s.joints[0].limit > 0))
  if (process.env.TEST_LEAN) {
    const proof = await verifyJointSolves(samples)
    assert.equal(proof.status, 'verified', JSON.stringify(proof))
    const altered = structuredClone(transition)
    altered.joints[0].control!.exponential!.leading *= 0.9
    const rejection = await verifyJointSolves([altered])
    assert.equal(rejection.status, 'rejected')
  }
})

test('two integrated drives sharing a light link agree in either joint order', async (t) => {
  const samples: JointSolve[] = []
  const scene = jointStress('exponential')
  const physics = scene.physics!
  const first = physics.joints!.first
  assert.ok(first.type === 'slider' && first.motor && 'velocity' in first.motor)
  first.axis = [1, 0, 0]
  first.limits = [-1, 1]
  first.motor.velocity = 17
  first.motor.maxEffort = 1
  const second = {
    ...first,
    a: 'middle',
    b: 'right',
    motor: { ...first.motor, velocity: -9, predictTravel: 'sustained' as const },
  }
  physics.forces![0].newtons = [-3, 0, 0]
  const results: number[][] = []
  for (const joints of [
    { first, second },
    { second, first },
  ]) {
    const world = await openPhysics(evaluate({ ...scene, physics: { ...physics, joints } }), {
      onJointSolve: (s) => samples.push(s),
    })
    t.after(() => world.free())
    for (let i = 0; i < 3; i++) world.step()
    const speeds = ['left', 'middle', 'right'].map((n) => world.motion(n).velocityMmS[0])
    assert.ok(Math.abs(speeds[0] + 0.001 * speeds[1] + speeds[2] + 3000 * world.dt) < 1e-9)
    results.push(speeds)
  }
  for (const [i, value] of results[0].entries()) assert.ok(Math.abs(value - results[1][i]) < 1e-9)
  if (process.env.TEST_LEAN) {
    const proof = await verifyJointSolves(samples)
    assert.equal(proof.status, 'verified', JSON.stringify(proof))
  }
})

test('redundant mounts preserve chain speed and spin across orientations and attachment points', async (t) => {
  const samples: JointSolve[] = []
  for (const variant of ['same', 'reverse', 'offset']) {
    const scene = jointStress('redundant', 5)
    const joint = scene.physics!.joints!.parallel
    if (variant === 'reverse') [joint.a, joint.b] = [joint.b, joint.a]
    if (variant === 'offset') joint.anchorA = [0.2, -0.3, 0.1]
    const w = await openPhysics(evaluate(scene), {
      jointResiduals: true,
      onJointSolve: (s) => samples.push(s),
    })
    t.after(() => w.free())
    for (let tick = 1; tick <= 3; tick++) {
      w.step()
      for (const name of ['left', 'middle', 'right']) {
        const m = w.motion(name)
        assert.ok(Math.abs(m.velocityMmS[0] - (tick === 3 ? (1000 * w.dt) / 2.001 : 0)) < 1e-9, variant)
        assert.ok(Math.abs(m.spinRadS[0] - 5 / 2.001) < 1e-9, variant)
      }
    }
    const summary = w.jointResiduals!.summary()
    assert.equal(summary.checked, 18)
    assert.ok(summary.linearMmS!.value < 1e-9 && summary.angularRadS!.value < 1e-9)
  }
  assert.ok(samples.every((s) => s.joints.length === 3))
  if (process.env.TEST_LEAN) {
    const proof = await verifyJointSolves(samples)
    assert.equal(proof.status, 'verified', JSON.stringify(proof))
  }
})

test('joint diagnostics keep the first breach and the larger end-of-tick peak', async () => {
  const scene = conflictingMounts()
  const keys = scene.animation!.tracks[0].keys
  // Prescribe 6 mm/s in the first half of tick 3, then 18 mm/s.
  keys.splice(2, 0, { time: 2.5 / 120, value: [-2.975, 0, 0] }, { time: 3 / 120, value: [-2.9, 0, 0] })
  const run = await simulate(evaluate(scene), 12, 12, { stop })
  const hit = run.breakpoint
  assert.ok(hit?.kind === 'jointResidual')
  assert.equal(hit.substep, 1)
  assert.ok(Math.abs(hit.value - 6) < 1e-9)
  const peak = run.jointResiduals!.linearMmS!
  assert.equal(peak.substep, 2)
  assert.ok(Math.abs(peak.value - 18) < 1e-9)
})

for (const kind of ['linear', 'angular', 'axial'] as const)
  test(kind + ' pose errors survive sparse sampling and match game replay', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      scene: conflictingMounts(kind),
      base: (await studio.call('inspect', {})).revision,
      label: kind,
    })
    const metric = kind === 'angular' ? 'angularRad' : 'linearMm'
    const options = {
      revision,
      stride: 12,
      stop: { ...stop, metric, joint: 'first', atLeast: 0.02 },
      capture: true,
    } as const
    const run = await studio.call('simulate', { ...options, steps: 12, profile: true })
    const trace = await studio.call('trace_game', { ...options, inputs: [{ x: 0, y: 0, ticks: 12 }] })
    const hit = run.breakpoint
    assert.ok(hit?.kind === 'jointResidual')
    assert.deepEqual(
      [hit.tick, hit.substep, hit.fraction, hit.subdivision, hit.joint],
      [3, 1, 0.5, 1, 'first'],
    )
    assert.deepEqual(trace.breakpoint, hit)
    assert.deepEqual(trace.jointResiduals, run.jointResiduals)
    assert.equal(trace.capture?.replay.tick, 3)
    assert.equal(run.capture?.simulation.tick, 3)
    const peak = run.jointResiduals![metric]!
    assert.ok(peak.value > hit.value)
    const first = run.frames.at(-1)!.joints!.first
    const expected =
      kind === 'angular' ? first.rotationErrorRad! : kind === 'axial' ? -first.travelMm! : first.gapMm
    assert.ok(Math.abs(peak.value - expected) < 1e-12)
    if (kind !== 'angular') assert.ok(Math.abs(hit.value - 0.05) < 1e-12)
    const stats = run.profile!.diagnostics!
    assert.equal(stats.jointProjectionLimitHits, 2)
    assert.ok(stats.jointProjectionFallbacks! >= 2)
    assert.equal(stats.jointProjectionPasses, 4 + 2 * 24)
  })

test('angular error resolves tiny swings, free twist and antiparallel axes', () => {
  const twist = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 1.4)
  const swing = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1e-10)
  assert.ok(Math.abs(jointRotationError(swing, 'slider') - 1e-10) < 1e-22)
  assert.equal(jointRotationError(twist, 'hinge'), 0)
  assert.equal(jointRotationError(twist, 'ball'), 0)
  assert.ok(Math.abs(jointRotationError(swing.multiply(twist), 'hinge') - 1e-10) < 1e-22)
  const flipped = new Quaternion(0, 0, -1, 0)
  assert.equal(jointRotationError(flipped, 'hinge'), Math.PI)
  assert.equal(jointRotationError(flipped, 'fixed'), Math.PI)
})

test('fast free hinge motion stays under pose limits while drift correction is active', async () => {
  const frame = evaluate(rotor)
  const run = await simulate(frame, 120, 120, {
    profile: true,
    stop: { kind: 'jointResidual', metric: 'angularRad', atLeast: 1e-9 },
  })
  assert.equal(run.breakpoint, null)
  assert.ok(run.frames.at(-1)!.joints!.spindle.angleRad! > 0.9)
  assert.ok(run.jointResiduals!.linearMm!.value < 1e-8)
  const stats = run.profile!.diagnostics!
  assert.ok(stats.jointDriftBlocks! > 0)
  assert.equal(stats.jointProjectionFallbacks, 0)
  assert.equal(stats.jointProjectionLimitHits, 0)
  const stopped = await simulate(frame, 120, 120, {
    stop: { kind: 'solver', metric: 'jointDriftBlocks', atLeast: 1 },
  })
  assert.ok(stopped.breakpoint?.kind === 'solver')
  assert.equal(stopped.breakpoint.tick, 1)
})

test('live joint snapshots retain their own first failure and peak', async (t) => {
  const world = await openPhysics(evaluate(conflictingMounts()), {
    jointResiduals: { ...stop, metric: 'linearMm' },
  })
  t.after(() => world.free())
  for (let i = 0; i < 3; i++) world.step()
  const monitor = world.jointResiduals!
  monitor.hit()!.value = 99
  monitor.summary().linearMm!.value = 99
  assert.ok(Math.abs(monitor.hit()!.value - 0.05) < 1e-12)
  assert.ok(Math.abs(monitor.summary().linearMm!.value - 0.1) < 1e-12)
})

test('a held hinge beyond its stop remains detectable after angular speed returns to zero', async () => {
  const scene = conflictingMounts('angular')
  const joints = scene.physics!.joints!
  const frame = evaluate({
    ...scene,
    physics: {
      ...scene.physics!,
      joints: {
        ...joints,
        first: { type: 'hinge', a: 'left', b: 'middle', axis: [1, 0, 0], limits: [-0.2, 1] },
      },
    },
  })
  const run = await simulate(frame, 14, 1, { profile: true })
  const sample = run.frames.at(-1)!.joints!.first
  assert.ok(Math.abs(sample.speedRadS!) < 1e-10)
  assert.ok(sample.axisErrorRad! < 1e-10)
  // The incompatible supports split the imposed angle between two joints.
  const other = run.frames.at(-1)!.joints!.second.rotationErrorRad!
  assert.ok(Math.abs(other - sample.angleRad! - Math.PI / 4) < 1e-10)
  assert.ok(sample.angleRad! < -0.2)
  const peak = run.jointResiduals!.angularRad!
  assert.equal(peak.joint, 'first')
  assert.ok(Math.abs(peak.value + sample.angleRad! + 0.2) < 1e-10)
})
