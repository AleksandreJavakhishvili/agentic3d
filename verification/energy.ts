import assert from 'node:assert/strict'
import { coastingBrush } from '../examples/paired-brush.js'
import { evaluate } from '../src/scene.js'
import { openPhysics, type EnergyReading as Reading } from '../src/sdk.js'
import { literals } from '../src/physics/lean-values.js'
import type { PhysicsWorld } from '../src/physics.js'
import { motionLiteral } from '../src/physics/carrier-certificate.js'

const terms = (r: Reading) => [
  r.rigidKineticJ,
  r.fiberKineticJ,
  r.springJ,
  r.fiberSpringJ,
  r.gravityJ,
  r.inputJ,
  r.forceWorkJ,
  r.torqueWorkJ,
]
function budget(a: Reading, b: Reading) {
  const left = terms(a),
    right = terms(b)
  const { scale, vector } = literals([...left, ...right])
  return 'Energy.withinNanojoule ' + scale + ' ' + vector(left) + ' ' + vector(right)
}

export async function* energyChecks() {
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

// Input dimensions are the unscaled, unparented parts of these fixtures.
function reconstruct(
  name: string,
  scene: ReturnType<typeof coastingBrush>,
  world: PhysicsWorld,
  r: Reading,
) {
  const p = scene.physics!
  const dt = p.dt / (p.substeps ?? 1)
  // Swapping any two unequal components preserves their exact sum.
  const actual = terms(r)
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
  const values = [dt, Math.PI, ...p.gravity, ...actual]
  const solids = Object.entries(p.bodies).map(([key, b]) => {
    assert.equal(b.type, 'dynamic')
    const m = world.motion(key)
    const dims = scene.parts![key].dimensions
    values.push(b.mass, ...dims, ...m.velocityMmS, ...m.spinRadS, ...m.orientation, ...m.centerMm)
    return { m, dims, mass: b.mass, shape: ['box', 'sphere', 'cylinder'].indexOf(b.shape) }
  })
  const layers = Object.entries(scene.fibers!).map(([key, f]) => {
    const nodes = world.strandNodes(key).flatMap(({ joint, tip }) => [joint, tip])
    assert.equal(nodes.length, f.count * 2)
    const mass = p.strandNodeMassKg! * (f.dynamics!.relativeMass ?? 1)
    const hz = f.dynamics!.frequencyHz
    values.push(mass, hz)
    for (const n of nodes) values.push(...n.positionMm, ...n.previousMm, ...n.targetMm)
    return { nodes, mass, hz }
  })
  const enc = literals(values)
  const { literal, vector, scale } = enc
  const bodies = solids.map(
    ({ m, dims, mass, shape }) =>
      '⟨' +
      [literal(mass), shape, vector(dims), vector(m.centerMm), motionLiteral(m, enc)].join(',') +
      '⟩',
  )
  const groups = layers.flatMap(({ nodes, mass, hz }) => {
    const list = nodes.map(
      (n) => '⟨' + [vector(n.positionMm), vector(n.previousMm), vector(n.targetMm)].join(',') + '⟩',
    )
    // Bound expression depth without pre-summing any numerical terms.
    const groups: string[] = []
    for (let i = 0; i < list.length; i += 16)
      groups.push(
        '⟨' + literal(mass) + ',' + literal(hz) + ',[' + list.slice(i, i + 16).join(',') + ']⟩',
      )
    return groups
  })
  const check =
    'Mechanical.accepts ' +
    [
      scale,
      literal(dt),
      literal(Math.PI),
      vector(p.gravity),
      '[' + bodies.join(',') + ']',
      name + 'Layers',
    ].join(' ')
  return [
    ...groups.map((g, i) => 'def ' + name + 'Group' + i + ' : Mechanical.Layer := ' + g),
    'def ' +
      name +
      'Layers : List Mechanical.Layer := [' +
      groups.map((_, i) => name + 'Group' + i).join(',') +
      ']',
    'theorem ' + name + ' : ' + check + ' ' + vector(actual) + ' = true := by decide +kernel',
    ...controls.map((bad) => 'example : ' + check + ' ' + vector(bad) + ' = false := by decide +kernel'),
    '#print axioms ' + name,
  ]
}
