import assert from 'node:assert/strict'
import { jointStress } from '../examples/joint-stress.js'
import { evaluate, openPhysics, type JointSolve } from '../src/sdk.js'

// Integrate backwards from a proposed endpoint independently of the
// engine's phase splitting. Step doubling resolves effort transitions.
function inverseDrive(speed: number, h: number, target: number, load: number, cap: number) {
  function rate(v: number) {
    return Math.max(-cap, Math.min(cap, 60 * (v - target))) - load
  }
  function rk4(v: number, t: number) {
    const a = rate(v),
      b = rate(v + (a * t) / 2),
      c = rate(v + (b * t) / 2),
      d = rate(v + c * t)
    return v + (t * (a + 2 * b + 2 * c + d)) / 6
  }
  function solve(v: number, t: number, depth: number): number {
    const mid = rk4(v, t / 2)
    const end = rk4(mid, t / 2)
    if (Math.abs(end - rk4(v, t)) < 1e-11 || depth === 24) return end
    return solve(solve(v, t / 2, depth + 1), t / 2, depth + 1)
  }
  return speed - solve(speed, h, 0) - load * h
}

function integratedSpeed(
  u: number,
  h: number,
  target: number,
  load: number,
  effort: number,
  inverse: number,
  response: number,
) {
  let lo = u - response * h * effort,
    hi = u + response * h * effort
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    if (mid === lo || mid === hi) break
    const impulse = inverseDrive(mid, h, target, load, effort * inverse) / inverse
    if (mid - u > response * impulse) hi = mid
    else lo = mid
  }
  return (lo + hi) / 2
}

// In this collinear fixture the fixed link makes the two bodies on the
// right a single payload. Reduce each captured solve to one relative speed.
function reference(
  sample: JointSolve,
  mass: number,
  effort: number,
  target: number,
  load: number | undefined,
) {
  const reaction = sample.joints.find((j) => j.name === 'first')!
  const initial = (name: string) => sample.bodies.find((b) => b.name === name)!.before.velocity[0]
  const payload = 1 + mass
  const u = (mass * initial('middle') + initial('right')) / payload - initial('left')
  const h = sample.seconds
  const response = 1 + 1 / payload
  const gain = (h * 60) / (1 + 1 / mass)
  const capped = (impulse: number) => Math.min(h * effort, Math.max(-h * effort, impulse))
  const free =
    load !== undefined
      ? integratedSpeed(u, h, target, load, effort, 1 + 1 / mass, response)
      : u + response * capped((gain * (target - u)) / (1 + gain * response))
  const x = reaction.mounts![1].center[0] - reaction.mounts![0].center[0] - 5
  const speed = Math.max(Math.min(0, -x / h), Math.min(Math.max(0, (1 - x) / h), free))
  const drive =
    load !== undefined && speed === free ? (speed - u) / response : capped(gain * (target - speed))
  const limit = (speed - u) / response - drive
  return {
    speed: Math.abs(
      sample.bodies.find((b) => b.name === 'middle')!.after.velocity[0] -
        sample.bodies.find((b) => b.name === 'left')!.after.velocity[0] -
        speed,
    ),
    drive: Math.abs(reaction.drive - drive),
    limit: Math.abs(reaction.limit - limit),
  }
}

const peaks = {
  duplicateTravel: 0,
  duplicateSpeed: 0,
  travel: 0,
  momentum: 0,
  speed: 0,
  drive: 0,
  limit: 0,
  locked: 0,
}
let runs = 0,
  solves = 0
type Trace = { positions: number[]; speeds: number[] }[]
async function check(
  mass: number,
  effort: number,
  target: number,
  load: number,
  mode: 'motor' | 'predictive' | 'exponential' | 'sustained',
  baseline?: Trace,
) {
  const scene = jointStress(mode)
  const physics = scene.physics!
  // The extra mount constrains exactly the same relative motion in
  // reverse. Its individual impulse need not match the original mount.
  if (baseline) physics.joints!.parallel = { ...physics.joints!.second, a: 'right', b: 'middle' }
  const trace: Trace = []
  const middle = physics.bodies.middle
  assert.ok(middle.type === 'dynamic')
  middle.mass = mass
  const first = physics.joints!.first
  assert.ok(first.type === 'slider' && first.motor && 'velocity' in first.motor)
  first.axis = [1, 0, 0]
  first.motor.maxEffort = effort
  first.motor.velocity = target
  physics.forces![0].newtons = [load, 0, 0]
  const samples: JointSolve[] = []
  const world = await openPhysics(evaluate(scene), {
    jointResiduals: true,
    onJointSolve: (s) => samples.push(s),
  })
  try {
    for (let tick = 1; tick <= 5; tick++) {
      const start = samples.length
      world.step()
      const integrated = mode === 'exponential' || mode === 'sustained'
      for (const sample of samples.slice(start)) {
        const acceleration = tick === 3 ? -1000 * load : 0
        if (integrated) assert.equal(sample.joints[0].control?.exponential?.load, acceleration || 0)
        const error = reference(sample, mass, effort, target, integrated ? acceleration : undefined)
        for (const key of ['speed', 'drive', 'limit'] as const)
          peaks[key] = Math.max(peaks[key], error[key])
        solves++
      }
      const [a, b, c] = ['left', 'middle', 'right'].map((name) => world.motion(name))
      const positions = [a, b, c].map((m) => m.centerMm[0])
      const speeds = [a, b, c].map((m) => m.velocityMmS[0])
      if (baseline) {
        const expected = baseline[tick - 1]
        for (let i = 0; i < 3; i++) {
          peaks.duplicateTravel = Math.max(
            peaks.duplicateTravel,
            Math.abs(positions[i] - expected.positions[i]),
          )
          peaks.duplicateSpeed = Math.max(peaks.duplicateSpeed, Math.abs(speeds[i] - expected.speeds[i]))
        }
      }
      trace.push({ positions, speeds })
      const travel = b.centerMm[0] - a.centerMm[0] - 5
      const total = a.velocityMmS[0] + mass * b.velocityMmS[0] + c.velocityMmS[0]
      peaks.travel = Math.max(peaks.travel, -travel, travel - 1)
      peaks.momentum = Math.max(
        peaks.momentum,
        Math.abs(total - (tick < 3 ? 0 : load * world.dt * 1000)),
      )
      peaks.locked = Math.max(peaks.locked, world.jointResiduals!.summary().linearMmS!.value)
    }
    assert.ok(samples.length >= 10)
    assert.ok(
      Object.values(peaks).every((v) => v < 1e-7),
      JSON.stringify({ mass, effort, target, load, mode, peaks }),
    )
    runs++
    return trace
  } finally {
    world.free()
  }
}
for (const mass of [0.0001, 0.001, 0.05, 1, 10])
  for (const effort of [0.3, 100, 1e6])
    for (const target of [-1000, -10, 0, 100, 3000])
      for (const load of [-3, 0, 3])
        for (const mode of ['motor', 'predictive', 'exponential', 'sustained'] as const) {
          const trace = await check(mass, effort, target, load, mode)
          await check(mass, effort, target, load, mode, trace)
        }
assert.equal(runs, 1800)
console.log(JSON.stringify({ runs, solves, peaks }, null, 2))
