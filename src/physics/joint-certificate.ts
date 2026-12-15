import { rotationAxis } from './rotation-axis.js'
import { z } from 'zod'
import { id } from '../id.js'
import { assembly, assemblyDefinition, assemblyValues, matchingRoot } from './assembly-certificate.js'
import { literals, solidShapes, orientationSchema, vectorSchema as vec } from './lean-values.js'
import { checkContactSource, specification } from './certificate.js'
import type { JointSolve } from './joint-audit.js'

export const jointVersion = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(7),
  z.literal(8),
  z.literal(9),
  z.literal(10),
])
export type JointVersion = z.infer<typeof jointVersion>
export const defaultJointVersion = 7
export const latestJointVersion = 10
export const poseLimits = z
  .strictObject({
    maxLinearMm: z.number().nonnegative(),
    maxAngularRad: z.number().nonnegative(),
  })
  .describe(
    'Check every active mount including travel overrun. Angular checks use a conservative twice-half-angle tangent bound.',
  )
type PoseLimits = z.output<typeof poseLimits>
const kinds = ['fixed', 'ball', 'hinge', 'slider'] as const
const motion = z.strictObject({ velocity: vec, spin: vec })
const mount = z.strictObject({
  center: vec,
  orientation: orientationSchema,
  offset: vec,
  frame: orientationSchema,
})
const placement = z.strictObject({ origin: vec, rotation: orientationSchema, center: vec })
const reaction = z.strictObject({
  name: id,
  type: z.enum(kinds),
  a: id,
  b: id,
  dynamicA: z.boolean(),
  dynamicB: z.boolean(),
  setup: z
    .strictObject({ anchor: vec, axis: vec, placements: z.tuple([placement, placement]) })
    .optional(),
  mounts: z.tuple([mount, mount]).optional(),
  armA: vec,
  armB: vec,
  axis: vec,
  linear: vec,
  couple: vec,
  drive: z.number(),
  limit: z.number(),
  maxEffort: z.number().nonnegative(),
  limited: z.boolean(),
  control: z
    .strictObject({
      coordinate: z.number(),
      inverseMass: z.number().positive(),
      target: z.number(),
      damping: z.number().nonnegative(),
      stiffness: z.number().nonnegative(),
      exponential: z
        .strictObject({
          load: z.number(),
          leading: z.number().nonnegative(),
          trailing: z.number().nonnegative(),
          impulse: z.number(),
          drift: z.number(),
        })
        .optional(),
      limits: z.tuple([z.number(), z.number()]).optional(),
      supportA: motion.optional(),
      supportB: motion.optional(),
    })
    .optional(),
})
const body = z.strictObject({
  rotationAxis: rotationAxis.optional(),
  reactionKgMm2S: vec.optional(),
  name: id,
  mass: z.number().positive(),
  shape: z.enum(solidShapes),
  dimensions: vec,
  orientation: orientationSchema,
  assembly: assembly.optional(),
  before: motion,
  after: motion,
  contactLinear: vec,
  contactAngular: vec,
})
const sample = z.strictObject({
  seconds: z.number().positive(),
  joints: z.array(reaction).min(1).max(512),
  bodies: z.array(body).min(1).max(1024),
})

export function jointStatements(
  observation: JointSolve,
  index: number,
  version: JointVersion = defaultJointVersion,
  bounds?: PoseLimits,
) {
  const requiresPoseLimits = version >= 8
  if (requiresPoseLimits !== (bounds !== undefined))
    throw Error('Joint pose limits require version 8 or later and vice versa')
  if (bounds !== undefined) poseLimits.parse(bounds)
  const legacy = version === 1
  const requiresMounts = version >= 3
  const requiresSetup = version >= 4
  const { seconds, joints, bodies } = sample.parse(observation)
  const endpoints = new Map(bodies.map((b) => [b.name, b]))
  if (endpoints.size !== bodies.length || new Set(joints.map((j) => j.name)).size !== joints.length)
    throw Error('Duplicate joint or body')
  const placements = new Map<string, number[]>()
  const poses = new Map<string, number[]>()
  const owners = new Set(joints.flatMap((r) => [r.a, r.b]))
  for (const b of bodies) {
    if (!!b.rotationAxis !== !!b.reactionKgMm2S || (version < 5 && b.rotationAxis))
      throw Error('Missing or unexpected world rotation reaction')
    for (const part of b.assembly?.parts ?? []) {
      if (part.name === b.name) continue
      if (owners.has(part.name)) throw Error('Duplicate joint collider ownership')
      owners.add(part.name)
    }
  }
  const values = [seconds]
  if (bounds) values.push(bounds.maxLinearMm, bounds.maxAngularRad)
  const controls = joints.map((r) => {
    if (
      r.a === r.b ||
      (!r.dynamicA && !r.dynamicB) ||
      r.dynamicA !== endpoints.has(r.a) ||
      r.dynamicB !== endpoints.has(r.b)
    )
      throw Error('Missing dynamic endpoint')
    values.push(...r.armA, ...r.armB, ...r.axis, ...r.linear, ...r.couple, r.drive, r.limit, r.maxEffort)
    if (!!r.mounts !== requiresMounts) throw Error('Missing or unexpected joint mounts')
    if (!!r.setup !== requiresSetup) throw Error('Missing or unexpected joint setup')
    if (r.setup) {
      values.push(...r.setup.anchor, ...r.setup.axis)
      r.setup.placements.forEach((p, i) => {
        const name = i === 0 ? r.a : r.b
        // Mechanical.validAssembly checks this center from the weighted
        // part volumes. Do not allow the mount to use a second center.
        const center = endpoints.get(name)?.assembly?.centerLocalMm
        if (center?.some((x, k) => x !== p.center[k])) throw Error('Inconsistent compound joint center')
        const data = [...p.origin, ...p.rotation, ...p.center]
        if (placements.get(name)?.some((x, k) => x !== data[k]))
          throw Error('Inconsistent starting placement')
        placements.set(name, data)
        values.push(...data)
      })
    }
    r.mounts?.forEach((m, i) => {
      const name = i === 0 ? r.a : r.b
      const pose = [...m.orientation, ...m.center]
      const expected = poses.get(name) ?? endpoints.get(name)?.orientation
      if (expected?.some((x, k) => x !== pose[k])) throw Error('Inconsistent joint pose')
      poses.set(name, pose)
      values.push(...pose, ...m.offset, ...m.frame)
    })
    const c = r.control
    const axial = r.type === 'slider' || r.type === 'hinge'
    if (!!c !== (axial && !legacy)) throw Error('Missing or unexpected joint control')
    if (!c) return
    if (r.limited !== !!c.limits || r.dynamicA === !!c.supportA || r.dynamicB === !!c.supportB)
      throw Error('Inconsistent joint control')
    const a = endpoints.get(r.a)?.after ?? c.supportA!,
      b = endpoints.get(r.b)?.after ?? c.supportB!
    const e = c.exponential
    if (e && version < 7) throw Error('Exponential drives require joint evidence version 7')
    if (e && c.damping * (seconds - e.leading - e.trailing) > 4)
      throw Error(
        'Exponential joint evidence requires damping times free duration at most 4. Increase substeps or use motorStepLimit.',
      )
    const proposal = e ? [e.load, e.leading, e.trailing, e.impulse, e.drift] : undefined
    if (proposal) values.push(...proposal)
    const scalars = [
      c.coordinate,
      c.inverseMass,
      c.target,
      c.damping,
      c.stiffness,
      ...(c.limits ?? [0, 0]),
    ]
    const vectors = [a.velocity, a.spin, b.velocity, b.spin]
    values.push(...scalars, ...vectors.flat())
    return { scalars, vectors, proposal }
  })
  for (const b of bodies) {
    values.push(
      b.mass,
      ...b.dimensions,
      ...b.orientation,
      ...b.before.velocity,
      ...b.after.velocity,
      ...b.before.spin,
      ...b.after.spin,
      ...b.contactLinear,
      ...b.contactAngular,
      ...(b.reactionKgMm2S ?? []),
    )
    if (b.assembly) {
      if (!matchingRoot(b.assembly, b.name, b.shape, b.dimensions))
        throw Error('Inconsistent joint assembly')
      values.push(...assemblyValues(b.assembly))
    }
  }
  const enc = literals(values)
  const { literal: n, vector: v, scale: s } = enc
  const lines: string[] = []
  const rows = joints.map((r, i) => {
    const ref = 'reaction' + index + '_' + i
    lines.push(
      'def ' +
        ref +
        ' : Joint.Reaction := ⟨' +
        [
          kinds.indexOf(r.type),
          v(r.armA),
          v(r.armB),
          v(r.axis),
          v(r.linear),
          v(r.couple),
          n(r.drive),
          n(r.limit),
          n(r.maxEffort),
          r.limited,
        ].join(',') +
        '⟩',
    )
    lines.push(
      'theorem joint' +
        index +
        '_' +
        i +
        ' : Joint.accepts ' +
        s +
        ' ' +
        n(seconds) +
        ' ' +
        ref +
        ' = true := by decide +kernel',
    )
    return ref
  })
  const bodyRefs = new Map<string, string>()
  for (const [i, b] of bodies.entries()) {
    const loads = joints.flatMap((r, k) =>
      r.a === b.name || r.b === b.name ? ['(' + rows[k] + ',' + (r.a === b.name) + ')'] : [],
    )
    if (!loads.length) throw Error('Unconnected joint endpoint')
    const ref = 'jointAssembly' + index + '_' + i
    if (b.assembly) lines.push(assemblyDefinition(ref, b.assembly, enc))
    const data = [
      n(b.mass),
      solidShapes.indexOf(b.shape),
      v(b.dimensions),
      v(b.orientation.slice(0, 3)),
      n(b.orientation[3]),
      b.assembly ? 'some ' + ref : 'none',
      v(b.before.velocity),
      v(b.after.velocity),
      v(b.before.spin),
      v(b.after.spin),
      v(b.contactLinear),
      v(b.contactAngular),
    ]
    const literal = '⟨' + data.join(',') + '⟩'
    // Keep the original source digest for version 1, which has no axial checks.
    const bodyRef = legacy ? literal : 'endpoint' + index + '_' + i
    if (!legacy) {
      bodyRefs.set(b.name, bodyRef)
      lines.push('def ' + bodyRef + ' : Joint.BodySample := ' + literal)
    }
    lines.push(
      'theorem jointBody' +
        index +
        '_' +
        i +
        (b.rotationAxis
          ? ` : Joint.supportedBody .${b.rotationAxis} ${v(b.reactionKgMm2S!)} `
          : ' : Joint.balanced ') +
        s +
        ' ' +
        bodyRef +
        ' [' +
        loads.join(',') +
        '] = true := by decide +kernel',
    )
  }
  const rotation = (q: number[]) => '⟨' + v(q.slice(0, 3)) + ',' + n(q[3]) + '⟩'
  joints.forEach((r, i) => {
    if (!r.mounts) return
    const mounts = r.mounts.map(
      (m) =>
        '⟨' + [v(m.center), rotation(m.orientation), v(m.offset), rotation(m.frame)].join(',') + '⟩',
    )
    lines.push(
      'theorem jointGeometry' +
        index +
        '_' +
        i +
        ' : Joint.mounted ' +
        s +
        ' ' +
        (r.control ? n(r.control.coordinate) : '0') +
        ' ' +
        rows[i] +
        ' ' +
        mounts.join(' ') +
        ' = true := by decide +kernel',
    )
    if (bounds) {
      const travel = r.control
        ? [n(r.control.coordinate), ...(r.control.limits?.map(n) ?? ['0', '0'])]
        : ['0', '0', '0']
      const args = [...travel, rows[i], ...mounts].join(' ')
      const linear =
        version >= 9 && r.type === 'slider' && r.limited
          ? `Joint.segmentBound ${s} ${n(bounds.maxLinearMm)} ${[...travel.slice(1), ...mounts].join(' ')}`
          : `Joint.linearBound ${s} ${n(bounds.maxLinearMm)} ${args}`
      const angular =
        version >= 10 && r.type === 'hinge' && r.limited
          ? `Joint.hingeBound ${s} ${n(bounds.maxAngularRad)} ${[...travel, ...mounts].join(' ')}`
          : `Joint.angularBound ${s} ${n(bounds.maxAngularRad)} ${args}`
      lines.push(
        `theorem jointLinear${index}_${i} : ${linear} = true := by decide +kernel`,
        `theorem jointAngular${index}_${i} : ${angular} = true := by decide +kernel`,
      )
    }
    if (r.setup) {
      const { anchor, axis, placements } = r.setup
      const initial = placements.map(
        (p) => '⟨' + [v(p.origin), rotation(p.rotation), v(p.center)].join(',') + '⟩',
      )
      lines.push(
        [
          'theorem jointSetup' + index + '_' + i,
          ': Joint.initialized',
          s,
          v(anchor),
          v(axis),
          ...initial,
          ...mounts,
          '= true := by decide +kernel',
        ].join(' '),
      )
    }
  })
  controls.forEach((control, i) => {
    if (!control) return
    const data = [...control.scalars.map(n), ...control.vectors.map(v)]
    const endpoint = (name: string) =>
      bodyRefs.has(name) ? '(some ' + bodyRefs.get(name) + ')' : 'none'
    const r = joints[i]
    const axis = (name: string) => endpoints.get(name)?.rotationAxis
    const restriction = (name: string) => (axis(name) ? `(some .${axis(name)})` : 'none')
    const check =
      axis(r.a) || axis(r.b)
        ? `Joint.restrictedEffective ${restriction(r.a)} ${restriction(r.b)}`
        : 'Joint.effective'
    lines.push(
      'theorem jointInertia' +
        index +
        '_' +
        i +
        ' : ' +
        check +
        ' ' +
        s +
        ' ' +
        n(r.control!.inverseMass) +
        ' ' +
        rows[i] +
        ' ' +
        endpoint(r.a) +
        ' ' +
        endpoint(r.b) +
        ' = true := by decide +kernel',
    )
    lines.push(
      'theorem jointControl' +
        index +
        '_' +
        i +
        (control.proposal
          ? ' : Joint.integrated ' + v(control.proposal) + ' '
          : ' : Joint.controlled ') +
        s +
        ' ' +
        n(seconds) +
        ' ' +
        rows[i] +
        ' ⟨' +
        data.join(',') +
        '⟩ = true := by decide +kernel',
    )
  })
  return lines
}

// Generate Lean only from validated numeric values, fixed tags and indices.
export async function jointSource(
  samples: JointSolve[],
  version: JointVersion = defaultJointVersion,
  bounds?: PoseLimits,
) {
  jointVersion.parse(version)
  if (!Array.isArray(samples) || !samples.length || samples.length > 512)
    throw Error('Expected 1 to 512 joint solves')
  const lines = Array.from(samples, (sample, index) =>
    jointStatements(sample, index, version, bounds),
  ).flat()
  const specs = await Promise.all(
    (['Contact', 'Balance', 'Carrier', 'Inertia', 'Mechanical', 'Motor', 'Joint'] as const).map(
      specification,
    ),
  )
  if (version !== 1) specs.push(await specification('Control'), await specification('JointInertia'))
  if (samples.some((sample) => sample.joints.some((j) => j.control?.exponential)))
    specs.push(await specification('VelocityDrive'), await specification('ExponentialControl'))
  if (version >= 3) specs.push(await specification('JointGeometry'))
  if (bounds) specs.push(await specification('JointPose'))
  if (version >= 9) specs.push(await specification('SliderPose'))
  if (version >= 10) specs.push(await specification('HingePose'))
  if (version >= 4) specs.push(await specification('JointSetup'))
  if (version >= 5 && samples.some((sample) => sample.bodies.some((b) => b.rotationAxis)))
    specs.push(await specification('RotationReaction'), await specification('ConstrainedJoint'))
  return [...specs.map((spec, i) => (i ? spec.replace(/^import Std\n/, '') : spec)), ...lines].join('\n')
}

export async function verifyJointSolves(samples: JointSolve[], bounds?: PoseLimits) {
  return checkContactSource(
    await jointSource(samples, bounds ? latestJointVersion : defaultJointVersion, bounds),
  )
}
