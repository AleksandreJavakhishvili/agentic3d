import type { ImpactReading } from './impact-laws.js'
import { Vector3, Quaternion } from 'three'
import { taperedContact, strandTolerance as tolerance } from './sphere-contact.js'
import { z } from 'zod'
import { id } from '../id.js'
import { vectorSchema as vec } from './balance-certificate.js'
import { literals } from './lean-values.js'

export const fiberSelection = z.strictObject({ entity: id, body: id, link: z.int().nonnegative() })
const pose = z.strictObject({ joint: vec, end: vec, center: vec })
const unit = z.number().min(0).max(1)
const sample = fiberSelection.extend({
  tick: z.int().positive(),
  substep: z.int().positive(),
  substeps: z.int().positive(),
  jointRadius: z.number().positive(),
  endRadius: z.number().nonnegative(),
  before: pose,
  after: pose,
  entry: z.strictObject({ lower: unit, upper: unit, t: unit }).optional(),
})
const positive = z.number().positive()
const solidData = sample.extend({
  solid: z.strictObject({
    shape: z.enum(['box', 'cylinder']),
    half: z.tuple([positive, positive, positive]),
    orientation: z
      .tuple([z.number(), z.number(), z.number(), z.number()])
      .refine((q) => Math.abs(Math.hypot(...q) - 1) < 1e-5),
  }),
})
export const fiberData = z.union([sample.extend({ radius: positive }), solidData])
export type FiberData = z.output<typeof fiberData>
export type FiberProbe = z.output<typeof fiberSelection> & {
  tick: number
  substep: number
  record: (sample: FiberData) => void
  impact?: (reading: ImpactReading) => void
}

export function fiberStatement(data: FiberData) {
  const { before, after, entry } = data
  const scalars = [data.jointRadius, data.endRadius, entry?.lower ?? 1, entry?.upper ?? 1, entry?.t ?? 0]
  const vectors = [before.joint, before.end, before.center, after.joint, after.end, after.center]
  if ('solid' in data) return statement(solidPredicate(data, scalars, vectors))
  scalars.unshift(data.radius)
  const { scale, vector, literal } = literals([...scalars, ...vectors.flat()])
  const args = [!!entry, scale, ...scalars.map(literal), ...vectors.map(vector)]
  return statement('Fiber.verify ' + args.join(' '))
}

function statement(predicate: string) {
  return `def fiberResult := ${predicate}
theorem coverage0 : fiberResult ≠ none := by decide +kernel
theorem fiber0 : fiberResult = some true := by decide +kernel`
}

// Candidate planes only. The kernel recomputes all four support tests
// from the original world-space coordinates, including the rotation.
function solidPredicate(data: z.output<typeof solidData>, scalars: number[], vectors: number[][]) {
  const { solid, before, after, entry, jointRadius, endRadius } = data
  const [x, y, z, w] = solid.orientation
  const cylinder = solid.shape === 'cylinder'
  const half = new Vector3(...solid.half)
  const inverse = new Quaternion(x, y, z, w).normalize().invert()
  const local = (p: typeof before, key: 'joint' | 'end') =>
    new Vector3(...p[key]).sub(new Vector3(...p.center)).applyQuaternion(inverse)
  const a = local(before, 'joint'),
    b = local(before, 'end'),
    c = local(after, 'joint'),
    d = local(after, 'end')
  const obstacle = {
    instance: { half, config: { shape: solid.shape } },
    position: new Vector3(),
    orientation: new Quaternion(),
    inverse: new Quaternion(),
    radius: 0,
  }
  const slabs: { stop: number; n: number[] }[] = []
  let counter = [-1, 0]
  function sample(time: number) {
    const joint = a.clone().lerp(c, time),
      end = b.clone().lerp(d, time)
    const { n, t, overlap } = taperedContact(joint, end, jointRadius, endRadius, obstacle, 52)
    if (overlap > tolerance && counter[0] < 0) counter = [time, t]
    return { time, joint, end, n }
  }
  type Pose = ReturnType<typeof sample>
  function covers(n: Vector3, l: Pose, r: Pose) {
    const support =
      half.z * Math.abs(n.z) +
      (cylinder
        ? Math.max(half.x, half.y) * Math.hypot(n.x, n.y)
        : half.x * Math.abs(n.x) + half.y * Math.abs(n.y))
    const clear = (p: Pose) =>
      p.joint.dot(n) - support >= jointRadius - tolerance &&
      p.end.dot(n) - support >= endRadius - tolerance
    return clear(l) && clear(r)
  }
  let budget = 64
  function propose(l: Pose, r: Pose, depth: number): boolean {
    if (counter[0] >= 0 || budget-- <= 0) return false
    for (const n of [r.n, l.n]) {
      if (covers(n, l, r)) {
        slabs.push({ stop: r.time, n: n.toArray() })
        return true
      }
    }
    if (!depth) return false
    const mid = sample((l.time + r.time) * 0.5)
    return propose(l, mid, depth - 1) && propose(mid, r, depth - 1)
  }
  propose(sample(0), sample(entry?.lower ?? 1), 12)
  const params = [...scalars, w]
  const points = [[x, y, z], solid.half, ...vectors]
  const { scale, literal, vector } = literals([
    ...params,
    ...points.flat(),
    ...counter,
    ...slabs.flatMap(({ stop, n }) => [stop, ...n]),
  ])
  const planes = slabs.map(({ stop, n }) => `⟨${literal(stop)},${vector(n)}⟩`)
  return [
    'FiberSolid.verify',
    !!entry,
    cylinder,
    scale,
    ...params.map(literal),
    ...points.map(vector),
    '[' + planes.join(',') + ']',
    ...counter.map(literal),
  ].join(' ')
}
