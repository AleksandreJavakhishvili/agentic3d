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
    scene: jointStress('boundary'),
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
    studio.call('simulate', { ...args, steps: 1, backend: 'rapier' }),
    /require native joints/,
  )
  await assert.rejects(
    studio.call('simulate', { ...args, steps: 1, stop: { ...stop, joint: 'missing' } }),
    /Unknown joint/,
  )
})

test('angular breakpoints respect joint selection', async () => {
  const frame = evaluate(jointStress('boundary', 5))
  const angular = { ...stop, metric: 'angularRadS' } as const
  const run = await simulate(frame, 2, 1, { stop: angular })
  assert.ok(run.breakpoint?.kind === 'jointResidual' && run.breakpoint.value > 4)
  const other = await simulate(frame, 2, 1, { stop: { ...angular, joint: 'second' } })
  assert.equal(other.breakpoint, null)
  assert.equal(other.jointResiduals!.checked, 4)
})

test('a slider inside its travel permits a locked-axis correction', async () => {
  const run = await simulate(evaluate(jointStress('slider')), 4, 1, { profile: true })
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
