import assert from 'node:assert/strict'
import { jointStress } from '../examples/joint-stress.js'
import { evaluate, openPhysics, type JointSolve } from '../src/sdk.js'

// In this collinear fixture the fixed link makes the two bodies on the
// right a single payload. Reduce each captured solve to one relative speed.
function reference(sample: JointSolve, mass: number, effort: number, target: number) {
  const reaction = sample.joints.find((j) => j.name === 'first')!
  const initial = (name: string) => sample.bodies.find((b) => b.name === name)!.before.velocity[0]
  const payload = 1 + mass
  const u = (mass * initial('middle') + initial('right')) / payload - initial('left')
  const h = sample.seconds
  const response = 1 + 1 / payload
  const gain = (h * 60) / (1 + 1 / mass)
  const capped = (impulse: number) => Math.min(h * effort, Math.max(-h * effort, impulse))
  const free = u + response * capped((gain * (target - u)) / (1 + gain * response))
  const x = reaction.mounts![1].center[0] - reaction.mounts![0].center[0] - 5
  const speed = Math.max(Math.min(0, -x / h), Math.min(Math.max(0, (1 - x) / h), free))
  const drive = capped(gain * (target - speed))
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

const peaks = { travel: 0, momentum: 0, speed: 0, drive: 0, limit: 0, locked: 0 }
let runs = 0,
  solves = 0
async function check(
  mass: number,
  effort: number,
  target: number,
  load: number,
  mode: 'motor' | 'predictive',
) {
  const scene = jointStress(mode)
  const physics = scene.physics!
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
      world.step()
      const [a, b, c] = ['left', 'middle', 'right'].map((name) => world.motion(name))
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
    for (const sample of samples) {
      const error = reference(sample, mass, effort, target)
      for (const key of ['speed', 'drive', 'limit'] as const)
        peaks[key] = Math.max(peaks[key], error[key])
      solves++
    }
    assert.ok(
      Object.values(peaks).every((v) => v < 1e-7),
      JSON.stringify({ mass, effort, target, load, mode, peaks }),
    )
    runs++
  } finally {
    world.free()
  }
}
for (const mass of [0.0001, 0.001, 0.05, 1, 10])
  for (const effort of [0.3, 100, 1e6])
    for (const target of [-1000, -10, 0, 100, 3000])
      for (const load of [-3, 0, 3])
        for (const mode of ['motor', 'predictive'] as const)
          await check(mass, effort, target, load, mode)
assert.equal(runs, 450)
console.log(JSON.stringify({ runs, solves, peaks }, null, 2))
