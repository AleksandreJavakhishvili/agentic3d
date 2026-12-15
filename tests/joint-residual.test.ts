import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { jointStress } from '../examples/joint-stress.js'
import { evaluate, openStudio, openPhysics, verifyJointSolves, type JointSolve } from '../src/sdk.js'
import { simulate } from '../src/physics.js'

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

test('simulation and game replay identify the same unresolved slider lock before the stride', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Joint stress',
    scene: jointStress('exponential'),
  })
  const args = { revision, stride: 12, observe: ['middle'], stop }
  const run = await studio.call('simulate', { ...args, steps: 12, capture: true })
  const hit = run.breakpoint
  assert.ok(hit?.kind === 'jointResidual')
  assert.deepEqual(
    [hit.tick, hit.substep, hit.subdivision, hit.fraction, hit.joint],
    [3, 1, 1, 0.5, 'first'],
  )
  assert.ok(hit.value > 3)
  assert.equal(run.capture!.simulation.tick, 3)
  assert.deepEqual(
    run.frames.map((f) => f.step),
    [0, 3],
  )
  const trace = await studio.call('trace_game', { ...args, inputs: [{ x: 0, y: 0, ticks: 12 }] })
  assert.deepEqual(trace.breakpoint, hit)
  assert.deepEqual(trace.jointResiduals, run.jointResiduals)
  assert.deepEqual(trace.samples.at(-1)!.motion, run.frames.at(-1)!.motion)
  assert.ok(run.jointResiduals!.linearMmS!.value > hit.value)
  await assert.rejects(
    studio.call('simulate', { ...args, steps: 1, stop: { ...stop, joint: 'missing' } }),
    /Unknown joint/,
  )
})

test('angular breakpoints respect joint selection', async () => {
  const frame = evaluate(jointStress('exponential', 5))
  const angular = { ...stop, metric: 'angularRadS' } as const
  const run = await simulate(frame, 2, 1, { stop: angular })
  assert.ok(run.breakpoint?.kind === 'jointResidual' && run.breakpoint.value > 4)
  const other = await simulate(frame, 2, 1, { stop: { ...angular, joint: 'second' } })
  assert.equal(other.breakpoint, null)
  assert.equal(other.jointResiduals!.checked, 4)
})

for (const mount of ['slider', 'boundary'] as const)
  test('transverse load stays locked on a passive ' + mount, async () => {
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

test('axial excess alone triggers the breakpoint with a powered slider at its stop', async () => {
  const scene = jointStress('exponential')
  const first = scene.physics!.joints!.first
  assert.ok(first.type === 'slider')
  first.axis = [1, 0, 0]
  const run = await simulate(evaluate(scene), 4, 1, { stop })
  assert.ok(run.breakpoint?.kind === 'jointResidual' && run.breakpoint.joint === 'first')
  assert.equal(run.breakpoint.tick, 3)
})

test('a joint breakpoint needs the native solver', async () => {
  const scene = jointStress()
  scene.physics!.backend = 'rapier'
  await assert.rejects(simulate(evaluate(scene), 1, 1, { stop }), /require native joints/)
})

for (const mode of ['motor', 'predictive'] as const)
  test('a ' + mode + ' slider stays on the stop under axial load', async (t) => {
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
