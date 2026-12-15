import { Ray, Vector3 } from 'three'
import { z } from 'zod'
import {
  sphereDistance,
  candidateDistance,
  castFields,
  queryBatch,
  type HitIdentity,
  type QueryWorld,
  type Collider,
} from './query.js'

export const raysSchema = z
  .array(z.strictObject(castFields))
  .min(1)
  .max(128)
  .describe('Nearest collider surface per ray in input order. A miss returns null.')
export type RayQuery = z.input<typeof raysSchema>[number]
type XYZ = [number, number, number]
export type RayHit = HitIdentity & { distance: number; point: XYZ; normal: XYZ }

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

export function castRays(queries: RayQuery[], world: QueryWorld): (RayHit | null)[] {
  const local = new Ray(),
    normal = new Vector3()
  return queryBatch(raysSchema.parse(queries), world, (_, origin, direction) => (shape, range) => {
    if (candidateDistance(origin, direction, range, shape) === null) return null
    local.origin.copy(origin).sub(shape.center).applyQuaternion(shape.inverse)
    local.direction.copy(direction).applyQuaternion(shape.inverse).normalize()
    const t = distance(local, shape, normal)
    if (!Number.isFinite(t) || t > range) return null
    return {
      distance: Math.max(0, t),
      point: origin.clone().addScaledVector(direction, t).toArray(),
      normal: normal.applyQuaternion(shape.rotation).normalize().toArray(),
    }
  })
}
