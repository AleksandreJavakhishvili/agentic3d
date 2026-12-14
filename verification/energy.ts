import assert from 'node:assert/strict'
import { coastingBrush } from '../examples/paired-brush.js'
import { evaluate } from '../src/scene.js'
import trip from '../examples/return-trip.json' with { type: 'json' }
import dial from '../examples/dial-catch.json' with { type: 'json' }
import { type MotorImpulse, openPhysics, type EnergyReading as Reading } from '../src/sdk.js'
import { jointStatements } from '../src/physics/joint-certificate.js'
import type { JointSolve } from '../src/sdk.js'
import { literals } from '../src/physics/lean-values.js'
import type { PhysicsWorld } from '../src/physics.js'
import { mechanicalStatements, observeMechanical } from '../src/physics/mechanical-certificate.js'

const terms = (r: Reading) => [
  r.rigidKineticJ,
  r.fiberKineticJ,
  r.springJ,
  r.fiberSpringJ,
  r.gravityJ,
  r.inputJ,
  r.forceWorkJ,
  r.torqueWorkJ,
  r.motorWorkJ,
]
function budget(a: Reading, b: Reading) {
  const left = terms(a),
    right = terms(b)
  const { scale, vector } = literals([...left, ...right])
  return 'Energy.withinNanojoule ' + scale + ' ' + vector(left) + ' ' + vector(right)
}

export async function* energyChecks() {
  yield* motorChecks()
  yield* holdChecks()
  for (const backend of ['native', 'rapier'] as const) {
    const scene = coastingBrush(backend, 1e-6)
    scene.physics!.substeps = 8
    const samples: Reading[] = []
    const evidence: string[][] = []
    const world: PhysicsWorld = await openPhysics(evaluate(scene), {
      onEnergy(r) {
        samples.push(r)
        if (r.samples === 89 || r.samples === 90)
          evidence.push(reconstruct(backend + 'Raw12_' + (r.samples - 88), scene, world, r))
      },
    })
    try {
      for (let tick = 1; tick <= 12; tick++) world.step()
      assert.equal(samples.length, 96)
      assert.equal(evidence.length, 2)
      for (const sample of evidence) yield* sample
      for (let i = 88; i < 96; i++) {
        const a = samples[i - 1],
          b = samples[i]
        const name = backend + 'Energy12_' + (i - 87)
        yield 'theorem ' + name + ' : ' + budget(a, b) + ' = true := by decide +kernel'
        if (i === 89) {
          // Keep the reported total and residual unchanged, corrupt only the spring reading.
          const bad = { ...b, fiberSpringJ: b.fiberSpringJ + 1e-4 }
          yield 'example : ' + budget(a, bad) + ' = false := by decide +kernel'
          yield '#print axioms ' + name
        }
      }
    } finally {
      world.free()
    }
  }
  // Exercise gravity on both solids and mobile nodes, and both remaining
  // collider inertia tensors. Collider shape is independent of visual mesh.
  const scene = coastingBrush('native', 1e-6)
  const p = scene.physics!
  p.gravity = [230, -190, -9810]
  assert.equal(p.bodies.lower.type, 'dynamic')
  assert.equal(p.bodies.upper.type, 'dynamic')
  p.bodies.lower.shape = 'sphere'
  p.bodies.upper.shape = 'cylinder'
  p.bodies.lower.angularVelocity = [-3, 1, 2]
  p.bodies.upper.angularVelocity = [4, -2, 1]
  scene.fibers!.fine.count = 4
  scene.fibers!.coarse.count = 5
  const world = await openPhysics(evaluate(scene), { energy: true })
  try {
    world.step()
    const r = world.energy()!
    assert.ok(r.gravityJ > 0)
    yield* reconstruct('gravityRaw', scene, world, r)
  } finally {
    world.free()
  }
}

function reconstruct(
  name: string,
  scene: ReturnType<typeof coastingBrush>,
  world: PhysicsWorld,
  r: Reading,
) {
  const { definitions, check, actual, vector, theorem } = mechanicalStatements(
    name,
    observeMechanical(scene, world, r),
  )
  // Swapping any two unequal components preserves their exact sum.
  const controls = [
    [0, 1],
    [1, 3],
    [3, 4],
  ].map(([i, j]) => {
    const bad = [...actual]
    assert.ok(Math.abs(actual[i] - actual[j]) > 1e-15)
    bad[i] = actual[j]
    bad[j] = actual[i]
    return bad
  })
  return [
    ...definitions,
    theorem,
    ...controls.map((bad) => 'example : ' + check + ' ' + vector(bad) + ' = false := by decide +kernel'),
    '#print axioms ' + name,
  ]
}

async function* motorChecks() {
  const frame = evaluate({ ...dial, physics: { ...dial.physics, backend: 'native' } })
  const samples: MotorImpulse[] = []
  const solves: JointSolve[] = []
  const world = await openPhysics(frame, {
    onMotor: (s) => samples.push(s),
    onJointSolve: (s) => solves.push(s),
  })
  try {
    world.setMotorTarget('slide', 20)
    world.step()
    assert.equal(samples.length, 4)
    assert.equal(solves.length, 2)
    yield* solves.flatMap((sample, i) => jointStatements(sample, i))
    for (const [i, s] of solves.flatMap((r) => r.joints).entries()) {
      assert.equal(s.drive, samples[i].impulse)
      assert.equal(s.name, samples[i].name)
    }
    assert.ok(samples.some((s) => s.type === 'slider' && s.workJ > 0))
    assert.ok(samples.some((s) => s.type === 'hinge' && s.workJ > 0))
    assert.equal(
      samples.reduce((sum, s) => sum + s.workJ, 0),
      world.energy()!.motorWorkJ,
    )
    for (const [i, s] of samples.entries()) {
      const j = frame.scene.physics!.joints![s.name]
      assert.ok('axis' in j && j.motor)
      const max = j.motor.maxEffort
      function predicate(impulse: number, work: number) {
        const terms = [s.seconds, max, impulse, s.speedBefore, s.speedAfter, work]
        const { scale, vector } = literals(terms)
        return 'Motor.accepts ' + scale + ' ' + vector(terms)
      }
      const name = 'dialMotor' + i
      yield 'theorem ' + name + ' : ' + predicate(s.impulse, s.workJ) + ' = true := by decide +kernel'
      yield 'example : ' + predicate(s.impulse, s.workJ + 1e-6) + ' = false := by decide +kernel'
      // Recompute the work too, so only the effort check can reject this change.
      const excessive = 2 * max * s.seconds
      yield (
        'example : ' +
        predicate(excessive, excessive * (s.speedBefore + s.speedAfter) * 0.5e-6) +
        ' = false := by decide +kernel'
      )
      if (i === 0) yield '#print axioms ' + name
    }
  } finally {
    world.free()
  }
}

export async function* holdChecks() {
  const { shuttle } = trip.physics.joints
  const force = -shuttle.motor.damping * shuttle.motor.velocity * trip.physics.bodies.car.mass
  const samples: MotorImpulse[] = []
  const frame = evaluate({
    ...trip,
    physics: {
      ...trip.physics,
      substeps: 1,
      forces: [{ target: 'car', start: 1, end: 1, newtons: [force / 1000, 0, 0] }],
      joints: {
        shuttle: { ...shuttle, limits: [-80, 80], motor: { ...shuttle.motor, predictTravel: true } },
      },
    },
  })
  const world = await openPhysics(frame, { onMotor: (s) => samples.push(s) })
  try {
    const start = world.jointState().shuttle.travelMm!
    world.step()
    const finish = world.jointState().shuttle.travelMm!
    assert.equal(samples.length, 1)
    const s = samples[0]
    assert.ok(s.speedBeforeSolve !== undefined && s.speedBeforeSolve < 0)
    function check(load: number, end: number, initial: number, work: number) {
      const data = [s.seconds, shuttle.motor.maxEffort, s.impulse, initial, s.speedAfter, work]
      const { scale, vector, literal } = literals([load, start, end, ...data])
      return (
        'Motor.holds ' + scale + ' ' + [load, start, end].map(literal).join(' ') + ' ' + vector(data)
      )
    }
    yield (
      'theorem balancedMotor : ' +
      check(force, finish, s.speedBefore, s.workJ) +
      ' = true := by decide +kernel'
    )
    yield (
      'example : ' + check(force + 1, finish, s.speedBefore, s.workJ) + ' = false := by decide +kernel'
    )
    yield (
      'example : ' +
      check(force, finish + 1e-5, s.speedBefore, s.workJ) +
      ' = false := by decide +kernel'
    )
    const oldWork = s.impulse * (s.speedBeforeSolve + s.speedAfter) * 0.5e-6
    yield (
      'example : ' + check(force, finish, s.speedBeforeSolve, oldWork) + ' = false := by decide +kernel'
    )
    yield '#print axioms balancedMotor'
  } finally {
    world.free()
  }
}
