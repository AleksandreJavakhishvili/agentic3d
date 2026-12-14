import assert from 'node:assert/strict'
import dial from '../examples/dial-catch.json' with { type: 'json' }
import trip from '../examples/return-trip.json' with { type: 'json' }
import { evaluate, openPhysics, type MotorImpulse } from '../src/sdk.js'
import { literals } from '../src/physics/lean-values.js'

const seconds = 1 / 30
// The last two drives pass both caps. Between them the acceleration
// falls from 1500 to 900, so the middle phase lasts log(5/3)/30.
const leading = 10 / 1500
const trailing = seconds - leading - Math.log(5 / 3) / 30
const cases = [
  { name: 'Hinge', target: 1, load: 0, cap: 200 },
  { name: 'Free', target: 32, load: 0, cap: 8000 },
  { name: 'Loaded', target: 32, load: -600, cap: 8000 },
  { name: 'Hold', target: 32, load: -960, cap: 8000 },
  { name: 'Capped', target: -32, load: 150, cap: 300, leading: seconds },
  { name: 'Release', target: 15, load: 0, cap: 300, leading: 5 / 300 },
  { name: 'Braking', target: 20, load: 1200, cap: 300, leading, trailing },
  { name: 'Reverse', target: -20, load: -1200, cap: 300, leading, trailing },
]

const damping = 30
type Case = (typeof cases)[number]

function fixture(c: Case) {
  if (c.name === 'Hinge') {
    const { hub, hand } = dial.physics.bodies
    const [width, height] = dial.parts.hand.dimensions
    const mass = (hand.mass * (width ** 2 + height ** 2)) / 12
    return {
      mass,
      frame: evaluate({
        ...dial,
        game: undefined,
        parts: { ...dial.parts, hand: { ...dial.parts.hand, position: dial.parts.hub.position } },
        physics: {
          backend: 'native',
          gravity: [0, 0, 0],
          dt: seconds,
          substeps: 1,
          bodies: { hub, hand: { ...hand, ccd: false, angularVelocity: [0, 0, -2] } },
          joints: {
            drive: { type: 'hinge', axis: [0, 0, 1], a: 'hub', b: 'hand', motor: drive(c, mass) },
          },
        },
      }),
    }
  }
  const mass = 2,
    load = c.load
  const { shuttle } = trip.physics.joints
  return {
    mass,
    frame: evaluate({
      ...trip,
      game: undefined,
      physics: {
        ...trip.physics,
        dt: seconds,
        substeps: 1,
        bodies: { ...trip.physics.bodies, car: { ...trip.physics.bodies.car, mass, ccd: false } },
        forces: load ? [{ target: 'car', start: 1, end: 1, newtons: [(mass * load) / 1000, 0, 0] }] : [],
        joints: { drive: { ...shuttle, limits: [-80, 80], motor: drive(c, mass) } },
      },
    }),
  }
}
function drive(c: Case, mass: number) {
  return { velocity: c.target, damping, maxEffort: mass * c.cap, predictTravel: 'exponential' }
}

export async function* velocityDriveChecks() {
  for (const c of cases) {
    const { name, target, load, cap } = c
    const { frame, mass } = fixture(c)
    const samples: MotorImpulse[] = []
    const world = await openPhysics(frame, { onMotor: (s) => samples.push(s) })
    try {
      const before = world.jointState().drive
      world.step()
      const after = world.jointState().drive
      assert.equal(samples.length, 1)
      const sample = samples[0]
      assert.equal(sample.seconds, seconds)
      const initialSpeed = before.speedMmS ?? before.speedRadS!
      const finalSpeed = after.speedMmS ?? after.speedRadS!
      assert.ok(Math.abs(initialSpeed - (name === 'Hinge' ? -2 : 0)) < 1e-12)
      assert.ok(Math.abs(sample.speedBefore - initialSpeed) < 1e-12)
      assert.ok(Math.abs(sample.speedAfter - finalSpeed) < 1e-12)
      const observation = {
        seconds,
        mass,
        damping,
        target,
        load,
        cap,
        initialSpeed,
        finalSpeed,
        travel: (after.travelMm ?? after.angleRad!) - (before.travelMm ?? before.angleRad!),
        impulse: sample.impulse,
        leading: c.leading ?? 0,
        trailing: c.trailing ?? 0,
      }
      function predicate(change: Partial<typeof observation> = {}) {
        const values = Object.values({ ...observation, ...change })
        const { scale, vector } = literals(values)
        return 'VelocityDrive.accepts ' + scale + ' ' + vector(values)
      }
      yield 'theorem velocityDrive' + name + ' : ' + predicate() + ' = true := by decide +kernel'
      if (name === 'Loaded' || name === 'Braking') {
        // Forge speed and momentum together to preserve impulse balance.
        for (const change of [
          { travel: observation.travel + 1e-6 },
          { impulse: sample.impulse + 1e-6 },
          { finalSpeed: observation.finalSpeed + 1e-5, impulse: sample.impulse + mass * 1e-5 },
          { leading: observation.leading + 1e-5 },
          { trailing: observation.trailing + 1e-5 },
          { damping: damping - 1 },
        ])
          yield 'example : ' + predicate(change) + ' = false := by decide +kernel'
        yield '#print axioms velocityDrive' + name
      }
    } finally {
      world.free()
    }
  }
}
