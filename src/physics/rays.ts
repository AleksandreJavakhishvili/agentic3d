import { Ray, Vector3 } from 'three'
import { z } from 'zod'
import {
  sphereDistance,
  candidateDistance,
  castFields,
  sourceSpace,
  directionField,
  unitDirection,
  queryBatch,
  type HitIdentity,
  type QueryWorld,
  type Collider,
} from './query.js'

export const beamSchema = z
  .strictObject({ ...castFields, surface: z.literal('collider').optional() })
  .refine(sourceSpace.check, sourceSpace.message)
const rayFields = {
  ...castFields,
  surface: z
    .enum(['collider', 'mesh'])
    .optional()
    .describe(
      'Use fitted colliders by default or intersect the triangles of rigid scene parts at the sampled pose.',
    ),
}
export const raySchema = z.strictObject(rayFields).refine(sourceSpace.check, sourceSpace.message)
const fanSchema = z
  .strictObject({
    ...rayFields,
    count: z
      .int()
      .min(2)
      .max(128)
      .describe('Number of ordered rays. Every ray counts against the sample budget.'),
    arcDegrees: z
      .number()
      .positive()
      .max(360)
      .describe(
        'Centered arc including both edges. A full circle starts at direction and omits the repeated endpoint.',
      ),
    axis: directionField
      .optional()
      .describe('Right-handed rotation axis in query space. Defaults to +Z.'),
  })
  .refine(sourceSpace.check, sourceSpace.message)
  .refine(
    (q) =>
      unitDirection(q.direction)
        .cross(unitDirection(q.axis ?? [0, 0, 1]))
        .lengthSq() > 1e-24,
    'Fan direction must not be parallel to axis',
  )
export const raysSchema = z
  .union([z.array(raySchema).min(1).max(128), fanSchema])
  .describe('A list of rays or one fan. Nearest surface in input or angular order, null for a miss.')
export type RayQuery = z.input<typeof raySchema>
export type RayBatch = z.input<typeof raysSchema>

export function rayCount(batch?: RayBatch) {
  return batch === undefined ? 0 : Array.isArray(batch) ? batch.length : batch.count
}

export function expandRays(queries: RayBatch): RayQuery[] {
  const batch = raysSchema.parse(queries)
  if (Array.isArray(batch)) return batch
  const { count, arcDegrees, axis, direction, ...fields } = batch
  const normal = unitDirection(axis ?? [0, 0, 1])
  const forward = unitDirection(direction)
  return Array.from({ length: count }, (_, i) => {
    const angle =
      arcDegrees === 360 ? (360 * i) / count : (arcDegrees * (2 * i - count + 1)) / (2 * (count - 1))
    return {
      ...fields,
      direction:
        angle === 0
          ? direction
          : forward
              .clone()
              .applyAxisAngle(normal, (angle * Math.PI) / 180)
              .toArray(),
    }
  })
}
type XYZ = [number, number, number]
export type RayHit = HitIdentity & { triangle?: number; distance: number; point: XYZ; normal: XYZ }

// The closest forward surface can be a cap or either wall root, including
// the far root when the origin lies inside the finite cylinder.
function cylinder(ray: Ray, r: number, h: number, normal: Vector3) {
  const { origin: o, direction: d } = ray
  let best = Infinity
  if (d.z !== 0)
    for (const sign of [-1, 1]) {
      const t = (sign * h - o.z) / d.z
      if (t >= 0 && t < best && Math.hypot(o.x + t * d.x, o.y + t * d.y) <= r) {
        normal.set(0, 0, sign)
        best = t
      }
    }
  const speed = Math.hypot(d.x, d.y)
  if (speed > 0) {
    const x = d.x / speed,
      y = d.y / speed
    const center = -(o.x * x + o.y * y)
    const perpendicular = o.x * y - o.y * x
    const delta = r * r - perpendicular * perpendicular
    if (delta >= 0) {
      const half = Math.sqrt(delta)
      for (const t of [(center - half) / speed, (center + half) / speed]) {
        if (t >= 0 && t < best && Math.abs(o.z + t * d.z) <= h) {
          normal.set(o.x + t * d.x, o.y + t * d.y, 0).normalize()
          best = t
        }
      }
    }
  }
  return best
}

function distance(ray: Ray, shape: Collider, normal: Vector3) {
  if (shape.box) {
    const p = ray.intersectBox(shape.box, new Vector3())
    if (!p) return Infinity
    const gap = shape.half.clone().sub(new Vector3(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)))
    const axis = gap.x <= gap.y && gap.x <= gap.z ? 0 : gap.y <= gap.z ? 1 : 2
    normal.set(0, 0, 0).setComponent(axis, Math.sign(p.getComponent(axis)))
    return p.distanceTo(ray.origin)
  }
  if (shape.ball) {
    const t = sphereDistance(ray.origin, ray.direction, shape.ball)
    if (!Number.isFinite(t)) return Infinity
    ray.at(t, normal).normalize()
    return t
  }
  return cylinder(ray, shape.radius, shape.half.z, normal)
}

export function castRays(queries: RayBatch, world: QueryWorld) {
  return prepareRays(queries)(world)
}

export function prepareRays(queries: RayBatch) {
  const batch = expandRays(queries)
  const local = new Ray(),
    normal = new Vector3()
  return (world: QueryWorld): (RayHit | null)[] =>
    queryBatch(batch, world, (q, origin, direction) => (shape, range, name) => {
      if (candidateDistance(origin, direction, range, shape) === null) return null
      local.origin.copy(origin).sub(shape.center).applyQuaternion(shape.inverse)
      local.direction.copy(direction).applyQuaternion(shape.inverse).normalize()
      let t: number, triangle: number | undefined
      if (q.surface === 'mesh') {
        if (!world.meshRay) throw Error('Mesh rays need a scene model')
        const hit = world.meshRay(name, local, normal)
        if (!hit) return null
        t = hit.distance
        triangle = hit.index
      } else t = distance(local, shape, normal)
      if (!Number.isFinite(t) || t > range) return null
      return {
        ...(triangle !== undefined ? { triangle } : {}),
        distance: Math.max(0, t),
        point: origin.clone().addScaledVector(direction, t).toArray(),
        normal: normal.applyQuaternion(shape.rotation).normalize().toArray(),
      }
    })
}
