import { Box3, Matrix4, Quaternion, Ray, Vector3 } from 'three'
import { z } from 'zod'
import type { PhysicsInput } from '../physics.js'
import { canCollide, layerList } from './layers.js'

const scalar = z.number().min(-1e9).max(1e9)
const xyz = z.tuple([scalar, scalar, scalar])
const bodyName = z.string().min(1)
export const raysSchema = z
  .array(
    z.strictObject({
      from: bodyName
        .optional()
        .describe(
          'Start relative to this collider center, skip self and respect mutual collision filters.',
        ),
      origin: xyz
        .optional()
        .describe(
          'World position in mm, or world-axis offset from the selected body. Defaults to zero.',
        ),
      direction: xyz
        .refine((v) => v.some((n) => n !== 0), 'Expected nonzero direction')
        .describe('World direction, normalized automatically.'),
      maxDistance: z.number().positive().max(1e9).describe('Inclusive range in mm.'),
      layers: layerList.optional(),
      exclude: z.array(bodyName).max(64).optional(),
    }),
  )
  .min(1)
  .max(128)
  .describe('Nearest collider surface per ray in input order. A miss returns null.')
export type RayQuery = z.input<typeof raysSchema>[number]
type XYZ = [number, number, number]
export type RayHit = { body: string; layer: string; distance: number; point: XYZ; normal: XYZ }

type Instance = PhysicsInput['instances'][number]
function collider(instance: Instance, matrix: number[]) {
  const center = new Vector3(),
    rotation = new Quaternion()
  new Matrix4().fromArray(matrix).decompose(center, rotation, new Vector3())
  // Local center and half extents already include object scale.
  center.add(instance.center.clone().applyQuaternion(rotation))
  const { half, config } = instance
  return {
    center,
    rotation,
    inverse: rotation.clone().invert(),
    box: config.shape === 'box' ? new Box3(half.clone().negate(), half) : undefined,
    ball: config.shape === 'sphere' ? Math.max(half.x, half.y, half.z) : undefined,
    radius: Math.max(half.x, half.y),
    half,
  }
}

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

function distance(ray: Ray, shape: ReturnType<typeof collider>, normal: Vector3) {
  if (shape.box) {
    const p = ray.intersectBox(shape.box, new Vector3())
    if (!p) return Infinity
    const gap = shape.half.clone().sub(new Vector3(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)))
    const axis = gap.x <= gap.y && gap.x <= gap.z ? 0 : gap.y <= gap.z ? 1 : 2
    normal.set(0, 0, 0).setComponent(axis, Math.sign(p.getComponent(axis)))
    return p.distanceTo(ray.origin)
  }
  if (shape.ball) {
    // Project before squaring to retain small offsets on long rays.
    const center = -ray.origin.dot(ray.direction)
    const perpendicular = normal.copy(ray.origin).addScaledVector(ray.direction, center)
    const delta = shape.ball ** 2 - perpendicular.lengthSq()
    if (delta < 0) return Infinity
    const half = Math.sqrt(delta)
    const t = center >= half ? center - half : center + half
    if (t < 0) return Infinity
    ray.at(t, normal).normalize()
    return t
  }
  return cylinder(ray, shape.radius, shape.half.z, normal)
}

export function castRays(
  queries: RayQuery[],
  instances: Instance[],
  poses: Record<string, number[]>,
  groups: number[],
  disabled: Set<string>,
  index: (name: string) => number,
) {
  const rays = raysSchema.parse(queries)
  const layers = new Set(instances.map((b) => b.config.layer ?? 'default'))
  const shapes = instances.map((b) => collider(b, poses[b.name]))
  const local = new Ray(),
    normal = new Vector3()
  return rays.map((q): RayHit | null => {
    const source = q.from === undefined ? undefined : index(q.from)
    const exclude = new Set(q.exclude?.map((name) => index(name)))
    for (const name of q.layers ?? [])
      if (!layers.has(name)) throw Error('Unknown collision layer ' + name)
    if (q.from && disabled.has(q.from)) return null
    const origin = new Vector3(...(q.origin ?? [0, 0, 0]))
    if (source !== undefined) origin.add(shapes[source].center)
    const [x, y, z] = q.direction
    const scale = Math.max(Math.abs(x), Math.abs(y), Math.abs(z))
    const direction = new Vector3(x / scale, y / scale, z / scale).normalize()
    let hit: RayHit | null = null
    // Instances are sorted by name, so exact ties keep the first body.
    for (let i = 0; i < instances.length; i++) {
      const { name, config } = instances[i]
      const layer = config.layer ?? 'default'
      if (
        i === source ||
        disabled.has(name) ||
        exclude.has(i) ||
        (q.layers && !q.layers.includes(layer))
      )
        continue
      if (source !== undefined && !canCollide(groups[source], groups[i])) continue
      const shape = shapes[i]
      local.origin.copy(origin).sub(shape.center).applyQuaternion(shape.inverse)
      local.direction.copy(direction).applyQuaternion(shape.inverse).normalize()
      const t = distance(local, shape, normal)
      if (!Number.isFinite(t) || t > q.maxDistance || (hit && t >= hit.distance)) continue
      hit = {
        body: name,
        layer,
        distance: Math.max(0, t),
        point: origin.clone().addScaledVector(direction, t).toArray(),
        normal: normal.applyQuaternion(shape.rotation).normalize().toArray(),
      }
    }
    return hit
  })
}
