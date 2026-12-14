import { expandedPhysics } from '../game/prefabs.js'
import { z } from 'zod'
import { id } from '../id.js'
import type { PhysicsWorld } from '../physics.js'
import type { Scene } from '../types.js'
import type { EnergyReading } from './energy.js'
import { motionLiteral, carrierMotionSchema, solidShapes } from './carrier-certificate.js'
import { vectorSchema as vec } from './balance-certificate.js'
import { literals } from './lean-values.js'

const nodeLimit = 512
const solid = carrierMotionSchema.extend({
  name: id,
  centerMm: vec,
  dimensionsMm: vec,
  mass: z.number().positive(),
  shape: z.enum(solidShapes),
})
const node = z.strictObject({ positionMm: vec, previousMm: vec, targetMm: vec })
const layer = z.strictObject({
  name: id,
  mass: z.number().positive(),
  hz: z.number().nonnegative(),
  count: z.int().positive(),
  nodes: z.array(node).min(2).max(nodeLimit),
})
const reading = z.strictObject({
  rigidKineticJ: z.number(),
  fiberKineticJ: z.number(),
  springJ: z.number(),
  fiberSpringJ: z.number(),
  gravityJ: z.number(),
})
export const mechanicalData = z
  .strictObject({
    tick: z.int().positive(),
    substep: z.int().positive(),
    substeps: z.int().min(1).max(8),
    backend: z.enum(['native', 'rapier']),
    dt: z.number().positive(),
    gravity: vec,
    solids: z.array(solid).max(64),
    layers: z.array(layer).max(32),
    reading,
  })
  .superRefine(({ solids, layers, substep, substeps }, ctx) => {
    const names = [...solids, ...layers].map((x) => x.name)
    if (
      !names.length ||
      new Set(names).size !== names.length ||
      substep > substeps ||
      layers.some((l) => l.nodes.length !== 2 * l.count) ||
      layers.reduce((n, l) => n + l.nodes.length, 0) > nodeLimit
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Expected a valid substep, distinct names and two nodes per strand, up to 512 nodes',
      })
  })
export type MechanicalData = z.output<typeof mechanicalData>
export type MechanicalProbe = {
  tick: number
  substep?: number
  record: (scene: Scene, world: PhysicsWorld, r: EnergyReading) => void
}

export function observeMechanical(scene: Scene, world: PhysicsWorld, r: EnergyReading) {
  const p = expandedPhysics(scene)!
  if (Object.keys(p.springs ?? {}).length)
    throw Error('Mechanical certificates do not cover rigid springs')
  const substeps = p.substeps ?? 1
  const solids = Object.entries(p.bodies).flatMap(([name, b]) => {
    if (b.type !== 'dynamic') return []
    const { enabled, ...motion } = world.motion(name)
    if (!enabled) throw Error('Mechanical certificates require enabled bodies')
    return [
      { ...motion, name, dimensionsMm: world.colliderDimensions(name), mass: b.mass, shape: b.shape },
    ]
  })
  let total = 0
  const layers = Object.entries(scene.fibers ?? {}).flatMap(([name, f]) => {
    if (!f.dynamics) return []
    total += 2 * f.count
    if (total > nodeLimit) throw Error('Mechanical certificates support up to 512 mobile nodes')
    const nodes = world.strandNodes(name).flatMap(({ joint, tip }) => [joint, tip])
    return [
      {
        nodes,
        name,
        count: f.count,
        mass: p.strandNodeMassKg! * (f.dynamics.relativeMass ?? 1),
        hz: f.dynamics.frequencyHz,
      },
    ]
  })
  const { rigidKineticJ, fiberKineticJ, springJ, fiberSpringJ, gravityJ } = r
  return mechanicalData.parse({
    tick: Math.ceil(r.samples / substeps),
    substep: ((r.samples - 1) % substeps) + 1,
    substeps,
    backend: p.backend,
    dt: p.dt / substeps,
    gravity: p.gravity,
    solids,
    layers,
    reading: { rigidKineticJ, fiberKineticJ, springJ, fiberSpringJ, gravityJ },
  })
}

export function mechanicalStatements(name: string, data: MechanicalData) {
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(name)) throw Error('Invalid theorem name')
  const { dt, gravity, solids, layers, reading: r } = data
  const actual = [r.rigidKineticJ, r.fiberKineticJ, r.springJ, r.fiberSpringJ, r.gravityJ]
  const values = [dt, Math.PI, ...gravity, ...actual]
  for (const m of solids)
    values.push(
      m.mass,
      ...m.dimensionsMm,
      ...m.velocityMmS,
      ...m.spinRadS,
      ...m.orientation,
      ...m.centerMm,
    )
  for (const { mass, hz, nodes } of layers) {
    values.push(mass, hz)
    for (const n of nodes) values.push(...n.positionMm, ...n.previousMm, ...n.targetMm)
  }
  const enc = literals(values)
  const { literal, vector, scale } = enc
  const bodies = solids.map(
    (m) =>
      '⟨' +
      [
        literal(m.mass),
        solidShapes.indexOf(m.shape),
        vector(m.dimensionsMm),
        vector(m.centerMm),
        motionLiteral(m, enc),
      ].join(',') +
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
      vector(gravity),
      '[' + bodies.join(',') + ']',
      name + 'Layers',
    ].join(' ')
  const definitions = [
    ...groups.map((g, i) => 'def ' + name + 'Group' + i + ' : Mechanical.Layer := ' + g),
    'def ' +
      name +
      'Layers : List Mechanical.Layer := [' +
      groups.map((_, i) => name + 'Group' + i).join(',') +
      ']',
  ]
  return {
    definitions,
    check,
    actual,
    vector,
    theorem: 'theorem ' + name + ' : ' + check + ' ' + vector(actual) + ' = true := by decide +kernel',
  }
}
