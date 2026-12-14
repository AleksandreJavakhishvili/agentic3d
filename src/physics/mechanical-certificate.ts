import { expandedPhysics } from '../game/prefabs.js'
import { z } from 'zod'
import { springSchema, minimumSpringLength } from './springs.js'
import { id } from '../id.js'
import type { PhysicsWorld } from '../physics.js'
import type { Scene } from '../types.js'
import type { EnergyReading } from './energy.js'
import { motionLiteral, carrierMotionSchema } from './carrier-certificate.js'
import { literals, vectorSchema as vec, solidShapes } from './lean-values.js'

const nodeLimit = 512
const assembly = z.strictObject({
  centerLocalMm: vec,
  inertiaKgMm2: z.array(z.number()).length(9),
  parts: z
    .array(
      z.strictObject({
        name: id,
        shape: z.enum(solidShapes),
        dimensionsMm: vec,
        orientation: carrierMotionSchema.shape.orientation,
        centerLocalMm: vec,
        massKg: z.number().positive(),
      }),
    )
    .min(2)
    .max(64),
})
const solid = carrierMotionSchema.extend({
  assembly: assembly.optional(),
  name: id,
  centerMm: vec,
  dimensionsMm: vec,
  mass: z.number().positive(),
  shape: z.enum(solidShapes),
})
const support = z.strictObject({
  name: id,
  centerMm: vec,
  orientation: carrierMotionSchema.shape.orientation,
})
const axis = z.strictObject({
  separationMm: z.number(),
  closingMmS: z.number(),
  impulseKgMmS: z.number(),
})
const solve = z.strictObject({
  mode: z.enum(['axial', 'point']),
  damping: z.number().min(0).max(1e6),
  axes: z.array(axis).min(1).max(3),
})
const spring = z.strictObject({
  solve: solve.optional(),
  integrator: z.literal('symplectic').optional(),
  name: id,
  a: id,
  b: id,
  anchorA: vec,
  anchorB: vec,
  restLength: springSchema.shape.restLength,
  stiffness: springSchema.shape.stiffness,
  tensionOnly: z.boolean(),
})
const transfer = z.strictObject({
  name: id,
  centerMm: vec,
  before: carrierMotionSchema,
  after: carrierMotionSchema,
  predicted: carrierMotionSchema,
  newtons: vec,
  torqueNmm: vec,
})
const suspension = z.strictObject({
  transfers: z.array(transfer).min(1).max(64).optional(),
  supports: z.array(support).max(64),
  links: z.array(spring).min(1).max(64),
})
const node = z.strictObject({ positionMm: vec, previousMm: vec, targetMm: vec })
const layer = z.strictObject({
  name: id,
  mass: z.number().positive(),
  hz: z.number().nonnegative(),
  bending: z
    .strictObject({
      hz: z.number().positive().max(1000),
      fractions: z.array(z.number().min(0).max(1)).max(nodeLimit / 2),
    })
    .optional(),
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
    suspension: suspension.optional(),
    reading,
  })
  .superRefine(({ solids, layers, substep, substeps, suspension }, ctx) => {
    if (solids.some((b) => b.assembly) && suspension && !suspension.transfers)
      ctx.addIssue({ code: 'custom', message: 'Compound spring observations require transfers' })
    if (layers.some((l) => l.bending) && suspension && !suspension.transfers)
      ctx.addIssue({ code: 'custom', message: 'Bending observations with springs require transfers' })
    if (suspension) {
      const { links, supports } = suspension
      for (const l of links) {
        const state = l.solve
        if (
          !!state !== !!links[0].solve ||
          (state &&
            (state.mode === 'point'
              ? state.axes.length !== 3 || l.restLength !== 0 || l.tensionOnly
              : state.axes.length !== 1 || state.axes[0].separationMm < 0))
        )
          ctx.addIssue({
            code: 'custom',
            message: 'Expected one axial or three point equations for every spring',
          })
      }
      const moving = new Set(solids.map((b) => b.name))
      const fixed = new Set(supports.map((b) => b.name))
      const used = new Set(links.flatMap((l) => [l.a, l.b]))
      if (!suspension.transfers && links.some((l) => l.integrator))
        ctx.addIssue({ code: 'custom', message: 'Symplectic observations require transfers' })
      if (suspension.transfers) {
        const names = new Set(suspension.transfers.map((t) => t.name))
        if (
          !links[0].solve ||
          names.size !== suspension.transfers.length ||
          [...names].some((n) => !moving.has(n) || !used.has(n)) ||
          [...used].some((n) => moving.has(n) && !names.has(n))
        )
          ctx.addIssue({
            code: 'custom',
            message: 'Expected one impulse transfer per connected dynamic body and all spring equations',
          })
      }
      if (
        fixed.size !== supports.length ||
        new Set(links.map((l) => l.name)).size !== links.length ||
        supports.some((b) => moving.has(b.name) || !used.has(b.name)) ||
        [...used].some((n) => !moving.has(n) && !fixed.has(n)) ||
        links.some((l) => l.a === l.b || (!moving.has(l.a) && !moving.has(l.b)))
      )
        ctx.addIssue({
          code: 'custom',
          message: 'Expected distinct spring names and two known endpoints including a dynamic body',
        })
    }
    const children: string[] = []
    for (const b of solids) {
      if (!b.assembly) continue
      const root = b.assembly.parts.find((p) => p.name === b.name)
      if (
        !root ||
        root.shape !== b.shape ||
        root.dimensionsMm.some((d, i) => d !== b.dimensionsMm[i]) ||
        root.orientation.some((n, i) => n !== (i === 3 ? 1 : 0)) ||
        b.assembly.parts.filter((p) => p.name === b.name).length !== 1
      )
        ctx.addIssue({ code: 'custom', message: 'Expected a matching assembly root in its own frame' })
      children.push(...b.assembly.parts.filter((p) => p.name !== b.name).map((p) => p.name))
    }
    const names = [...solids, ...layers].map((x) => x.name)
    if (
      !names.length ||
      new Set([...names, ...children]).size !== names.length + children.length ||
      substep > substeps ||
      layers.some(
        (l) => l.nodes.length !== 2 * l.count || (l.bending && l.bending.fractions.length !== l.count),
      ) ||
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
  const observations = world.springSolve()
  const transfers = world.springTransfers()?.map((t) => ({
    ...t,
    ...(world.appliedLoad(t.name) ?? { newtons: [0, 0, 0], torqueNmm: [0, 0, 0] }),
  }))
  const links = Object.entries(p.springs ?? {}).map(
    ([name, { a, b, anchorA, anchorB, restLength, stiffness, tensionOnly, integrator }]) => ({
      ...(integrator === 'symplectic' ? { integrator } : {}),
      name,
      solve: observations?.[name],
      a,
      b,
      anchorA,
      anchorB,
      restLength,
      stiffness,
      tensionOnly,
    }),
  )
  if (links.length && (!transfers || links.some((l) => !l.solve)))
    throw Error('Missing spring solve observation')
  const supports = [...new Set(links.flatMap((l) => [l.a, l.b]))]
    .filter((name) => p.bodies[name].type !== 'dynamic')
    .map((name) => {
      const { centerMm, orientation, enabled } = world.motion(name)
      if (!enabled) throw Error('Mechanical certificates require enabled supports')
      return { name, centerMm, orientation }
    })
  const substeps = p.substeps ?? 1
  const solids = Object.entries(p.bodies).flatMap(([name, b]) => {
    if (b.type !== 'dynamic') return []
    const { enabled, ...motion } = world.motion(name)
    if (!enabled) throw Error('Mechanical certificates require enabled bodies')
    const assembly = world.compoundMass(name)
    return [
      {
        ...motion,
        ...(assembly ? { assembly } : {}),
        name,
        dimensionsMm: world.colliderDimensions(name),
        mass: b.mass,
        shape: b.shape,
      },
    ]
  })
  let total = 0
  const layers = Object.entries(scene.fibers ?? {}).flatMap(([name, f]) => {
    if (!f.dynamics) return []
    total += 2 * f.count
    if (total > nodeLimit) throw Error('Mechanical certificates support up to 512 mobile nodes')
    const strands = world.strandNodes(name)
    const nodes = strands.flatMap(({ joint, tip }) => [joint, tip])
    return [
      {
        nodes,
        name,
        count: f.count,
        mass: p.strandNodeMassKg! * (f.dynamics.relativeMass ?? 1),
        hz: f.dynamics.frequencyHz,
        ...(f.dynamics.bendHz
          ? { bending: { hz: f.dynamics.bendHz, fractions: strands.map((n) => n.jointFraction) } }
          : {}),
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
    ...(links.length ? { suspension: { supports, links, transfers } } : {}),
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
  for (const { assembly } of solids) {
    if (!assembly) continue
    values.push(...assembly.centerLocalMm, ...assembly.inertiaKgMm2)
    for (const part of assembly.parts)
      values.push(part.massKg, ...part.dimensionsMm, ...part.centerLocalMm, ...part.orientation)
  }
  for (const { mass, hz, nodes, bending } of layers) {
    values.push(mass, hz)
    if (bending) values.push(bending.hz, ...bending.fractions)
    for (const n of nodes) values.push(...n.positionMm, ...n.previousMm, ...n.targetMm)
  }
  const { links, supports } = data.suspension ?? { links: [], supports: [] }
  const equations = links.flatMap(
    (l) =>
      l.solve?.axes.map((a) => ({
        link: l,
        axis: a,
        damping: l.solve!.damping,
        point: l.solve!.mode === 'point',
      })) ?? [],
  )
  if (equations.length) values.push(minimumSpringLength)
  for (const { axis, damping } of equations)
    values.push(axis.separationMm, axis.closingMmS, axis.impulseKgMmS, damping)
  const poses = new Map([...solids, ...supports].map((b) => [b.name, b]))
  for (const b of supports) values.push(...b.centerMm, ...b.orientation)
  for (const l of links) values.push(...l.anchorA, ...l.anchorB, l.stiffness, l.restLength)
  const transfers = data.suspension?.transfers ?? []
  for (const t of transfers) {
    values.push(...t.centerMm, ...t.newtons, ...t.torqueNmm)
    for (const m of [t.before, t.after, t.predicted])
      values.push(...m.orientation, ...m.velocityMmS, ...m.spinRadS)
  }
  const enc = literals(values)
  const { literal, vector, scale } = enc
  const assemblies = new Map<string, string>()
  const assemblyDefs: string[] = []
  for (const [i, b] of solids.entries()) {
    if (!b.assembly) continue
    const ref = name + 'Assembly' + i
    assemblies.set(b.name, '(some ' + ref + ')')
    const { centerLocalMm, inertiaKgMm2, parts } = b.assembly
    const columns = [0, 3, 6].map((start) => vector(inertiaKgMm2.slice(start, start + 3)))
    const pieces = parts.map(
      (p) =>
        '⟨' +
        [
          solidShapes.indexOf(p.shape),
          vector(p.dimensionsMm),
          vector(p.centerLocalMm),
          vector(p.orientation.slice(0, 3)),
          literal(p.orientation[3]),
          literal(p.massKg),
        ].join(',') +
        '⟩',
    )
    assemblyDefs.push(
      'def ' +
        ref +
        ' : Mechanical.Assembly := ⟨' +
        [vector(centerLocalMm), ...columns, '[' + pieces.join(',') + ']'].join(',') +
        '⟩',
    )
  }
  const anchor = (body: string, offset: number[], source = poses) => {
    const { centerMm, orientation } = source.get(body)!
    return (
      '⟨' +
      [vector(centerMm), vector(orientation.slice(0, 3)), literal(orientation[3]), vector(offset)].join(
        ',',
      ) +
      '⟩'
    )
  }
  const springs = links.map(
    (l) =>
      '⟨' +
      [
        anchor(l.a, l.anchorA),
        anchor(l.b, l.anchorB),
        literal(l.restLength),
        literal(l.stiffness),
        l.tensionOnly,
      ].join(',') +
      '⟩',
  )
  const transferDefs: string[] = []
  const transferChecks: string[] = []
  const closingChecks: string[] = []
  if (transfers.length) {
    const initial = new Map(poses)
    for (const t of transfers)
      initial.set(t.name, { name: t.name, centerMm: t.centerMm, orientation: t.before.orientation })
    const predictions = new Map(transfers.map((t, i) => [t.name, name + 'Prediction' + i]))
    for (const t of transfers)
      transferDefs.push(
        'def ' + predictions.get(t.name) + ' : Carrier.Motion := ' + motionLiteral(t.predicted, enc),
      )
    const loads = new Map(transfers.map((t) => [t.name, [] as string[]]))
    for (const [i, l] of links.entries()) {
      const { mode, axes } = l.solve!
      const pack = (key: 'separationMm' | 'impulseKgMmS' | 'closingMmS') =>
        vector([axes[0][key], axes[1]?.[key] ?? 0, axes[2]?.[key] ?? 0])
      const ref = name + 'Start' + i
      transferDefs.push(
        'def ' +
          ref +
          ' : Transfer.Link := ⟨' +
          [
            anchor(l.a, l.anchorA, initial),
            anchor(l.b, l.anchorB, initial),
            mode === 'point',
            pack('separationMm'),
            pack('impulseKgMmS'),
          ].join(',') +
          '⟩',
      )
      const closingArgs = [
        scale,
        literal(minimumSpringLength),
        literal(l.restLength),
        l.tensionOnly,
        ref,
        pack('closingMmS'),
        predictions.get(l.a) ?? 'Transfer.still',
        predictions.get(l.b) ?? 'Transfer.still',
      ]
      closingChecks.push(
        `theorem closing${i} : Transfer.closing ${closingArgs.join(' ')} = true := by decide +kernel`,
      )
      loads.get(l.a)?.push('Transfer.contribution ' + scale + ' ' + ref + ' true')
      loads.get(l.b)?.push('Transfer.contribution ' + scale + ' ' + ref + ' false')
    }
    for (const [i, t] of transfers.entries()) {
      const solid = solids.find((b) => b.name === t.name)!
      const args = [
        scale,
        literal(solid.mass),
        data.backend === 'rapier',
        solidShapes.indexOf(solid.shape),
        vector(solid.dimensionsMm),
        assemblies.get(solid.name) ?? 'none',
        motionLiteral(t.before, enc),
        motionLiteral(t.after, enc),
        predictions.get(t.name),
        literal(dt),
        vector(gravity),
        vector(t.newtons),
        vector(t.torqueNmm),
        '[' + loads.get(t.name)!.join(',') + ']',
      ]
      const ref = name + 'Transfer' + i
      transferDefs.push('def ' + ref + ' := Transfer.accepts ' + args.join(' '))
      transferChecks.push(
        `theorem transfer${i} : ${ref} = true := by first | decide +kernel | (have bad : ${ref} = false := by decide +kernel; fail "Transfer predicate refuted")`,
      )
    }
  }
  const impulseChecks = equations.map(({ axis, damping, link, point }, i) => {
    const args = [
      scale,
      literal(dt),
      literal(minimumSpringLength),
      literal(link.stiffness),
      literal(damping),
      literal(link.restLength),
      literal(axis.separationMm),
      literal(axis.closingMmS),
      literal(axis.impulseKgMmS),
      link.tensionOnly,
      point,
      link.integrator === 'symplectic',
    ]
    return `theorem spring${i} : Mechanical.impulse ${args.join(' ')} = true := by decide +kernel`
  })
  const bodies = solids.map(
    (m) =>
      '⟨' +
      [
        literal(m.mass),
        solidShapes.indexOf(m.shape),
        vector(m.dimensionsMm),
        vector(m.centerMm),
        motionLiteral(m, enc),
        assemblies.get(m.name) ?? 'none',
      ].join(',') +
      '⟩',
  )
  const groups = layers.flatMap(({ nodes, mass, hz, bending }) => {
    const list = nodes.map(
      (n) => '⟨' + [vector(n.positionMm), vector(n.previousMm), vector(n.targetMm)].join(',') + '⟩',
    )
    // Bound expression depth without pre-summing any numerical terms.
    const groups: string[] = []
    const bendHz = bending ? literal(bending.hz) : '0'
    for (let i = 0; i < list.length; i += 16) {
      const pairs = list.slice(i, i + 16).join(',')
      const ratios =
        bending?.fractions
          .slice(i / 2, i / 2 + 8)
          .map(literal)
          .join(',') ?? ''
      groups.push(`⟨${literal(mass)},${literal(hz)},[${pairs}],${bendHz},[${ratios}]⟩`)
    }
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
      '[' + springs.map((_, i) => name + 'Link' + i).join(',') + ']',
    ].join(' ')
  const definitions = [
    ...assemblyDefs,
    ...springs.map((l, i) => 'def ' + name + 'Link' + i + ' : Mechanical.Spring := ' + l),
    ...groups.map((g, i) => 'def ' + name + 'Group' + i + ' : Mechanical.Layer := ' + g),
    'def ' +
      name +
      'Layers : List Mechanical.Layer := [' +
      groups.map((_, i) => name + 'Group' + i).join(',') +
      ']',
  ]
  const predicate = name + 'Accepts'
  definitions.push('def ' + predicate + ' := ' + check + ' ' + vector(actual))
  return {
    definitions,
    impulseChecks,
    transferDefs,
    transferChecks,
    closingChecks,
    check,
    actual,
    vector,
    theorem: `theorem ${name} : ${predicate} = true := by first | decide +kernel | (have bad : ${predicate} = false := by decide +kernel; fail "Mechanical predicate refuted")`,
  }
}
