import { Quaternion, Vector3 } from 'three'
import { z } from 'zod'
import { localPose } from '../pose.js'
import {
  castFields,
  queryBatch,
  xyz,
  type Collider,
  type HitIdentity,
  type QueryWorld,
} from './query.js'
import { castBounds, sweepSeparation, type CastBounds } from './cast-bounds.js'
import { sweepConvex, type Convex, type CastContact } from './convex-cast.js'

const size = z.number().positive().max(1e6)
const rotation = xyz
  .optional()
  .describe('World XYZ rotation in degrees. Cylinders and capsules use local Z.')
const shape = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('sphere'), radius: size }),
  z.strictObject({ type: z.literal('box'), halfExtents: z.tuple([size, size, size]), rotation }),
  z.strictObject({ type: z.literal('cylinder'), radius: size, halfHeight: size, rotation }),
  z.strictObject({ type: z.literal('capsule'), radius: size, halfSegment: size, rotation }),
  z.strictObject({ type: z.literal('hull'), points: z.array(xyz).min(1).max(128), rotation }),
])
export const castsSchema = z
  .array(
    z
      .strictObject({
        ...castFields,
        verify: z
          .boolean()
          .optional()
          .describe('Bracket returned hits and check missed paths for separation in cast reports.'),
        shape: shape
          .optional()
          .describe(
            'Omit to sweep the current collider of from. Explicit probes use world orientation.',
          ),
        margin: z
          .number()
          .nonnegative()
          .max(1e6)
          .optional()
          .describe('Extra clearance around the probe in mm.'),
      })
      .refine((q) => q.from !== undefined || q.shape !== undefined, 'Specify from or shape'),
  )
  .min(1)
  .max(32)
  .describe(
    'Sweep convex shapes against rigid bodies at the current pose. Returns nearest hits in order or null for misses.',
  )
export type ShapeCast = z.input<typeof castsSchema>[number]
export type ShapeHit = CastContact & HitIdentity & { bounds?: CastBounds }

function ball(radius: number): Convex {
  return { ball: true, radius, bound: radius, support: () => new Vector3() }
}
function solid(half: Vector3, rotation: Quaternion, box: boolean): Convex {
  const inverse = rotation.clone().invert()
  const radius = Math.max(half.x, half.y)
  return {
    radius: 0,
    bound: box ? half.length() : Math.hypot(radius, half.z),
    support(n) {
      const d = n.clone().applyQuaternion(inverse)
      if (box) d.set(Math.sign(d.x) * half.x, Math.sign(d.y) * half.y, Math.sign(d.z) * half.z)
      else {
        const length = Math.hypot(d.x, d.y)
        d.set(
          length ? (radius * d.x) / length : 0,
          length ? (radius * d.y) / length : 0,
          Math.sign(d.z) * half.z,
        )
      }
      return d.applyQuaternion(rotation)
    },
  }
}
export function fitted(c: Collider) {
  return c.ball ? ball(c.ball) : solid(c.half, c.rotation, !!c.box)
}
function probe(s: z.output<typeof shape>): Convex {
  if (s.type === 'sphere') return ball(s.radius)
  const rotation = new Quaternion().setFromRotationMatrix(
    localPose({ position: [0, 0, 0], rotation: s.rotation }),
  )
  if (s.type === 'box') return solid(new Vector3(...s.halfExtents), rotation, true)
  if (s.type === 'cylinder') return solid(new Vector3(s.radius, s.radius, s.halfHeight), rotation, false)
  if (s.type === 'capsule') {
    const axis = new Vector3(0, 0, s.halfSegment).applyQuaternion(rotation)
    return {
      radius: s.radius,
      bound: s.radius + s.halfSegment,
      support: (n) => axis.clone().multiplyScalar(Math.sign(n.dot(axis))),
    }
  }
  const points = s.points.map((p) => new Vector3(...p).applyQuaternion(rotation))
  return {
    radius: 0,
    bound: Math.max(...points.map((p) => p.length())),
    support: (n) => {
      let best = points[0]
      for (const p of points) if (p.dot(n) > best.dot(n)) best = p
      return best.clone()
    },
  }
}
type Query = z.output<typeof castsSchema>[number]
function movingShape(query: Query, source?: Collider) {
  const moving = query.shape ? probe(query.shape) : fitted(source!)
  moving.radius += query.margin ?? 0
  moving.bound += query.margin ?? 0
  return moving
}

function hits(queries: Query[], world: QueryWorld): (ShapeHit | null)[] {
  return queryBatch(
    queries,
    world,
    (query, origin, direction, source) => {
      const moving = movingShape(query, source)
      return (target, range) => {
        const fixed = fitted(target)
        const hit = sweepConvex(moving, origin, direction, fixed, target.center, range)
        if (!hit || !query.verify) return hit
        const bounds: CastBounds = hit.initialContact
          ? { status: 'unresolved', reason: 'initial contact', iterations: 0 }
          : castBounds(moving, origin, direction, fixed, target.center)
        return { ...hit, bounds }
      }
    },
    (q) => !q.shape,
  )
}

export function castShapes(queries: ShapeCast[], world: QueryWorld) {
  return hits(castsSchema.parse(queries), world)
}

export type MissCheck = { pairs: number } & (
  | { status: 'empty' | 'disabled' }
  | (HitIdentity & ({ status: 'unresolved' } | NonNullable<ReturnType<typeof sweepSeparation>>))
)

export function castReport(queries: ShapeCast[], world: QueryWorld) {
  const parsed = castsSchema.parse(queries)
  const castHits = hits(parsed, world)
  const misses = parsed.flatMap((q, i) => (q.verify && !castHits[i] ? [{ ...q, i, pairs: 0 }] : []))
  const castMisses: (MissCheck | null)[] = parsed.map(() => null)
  if (misses.length) {
    // Reuse exactly the same filters and compound expansion. Rank pairs by
    // certified gap instead of time, with unresolved pairs always first.
    const weakest = queryBatch(
      misses,
      world,
      (q, origin, direction, source) => {
        const moving = movingShape(q, source)
        return (target) => {
          q.pairs++
          const s = sweepSeparation(
            moving,
            origin,
            direction,
            fitted(target),
            target.center,
            q.maxDistance,
          )
          return { distance: s?.gapMm ?? 0, check: s ?? { status: 'unresolved' as const } }
        }
      },
      (q) => !q.shape,
    )
    misses.forEach(({ i, pairs, from }, j) => {
      const result = weakest[j]
      if (!result) {
        castMisses[i] = { pairs, status: from && world.disabled.has(from) ? 'disabled' : 'empty' }
      } else {
        const { distance, check, ...identity } = result
        castMisses[i] = { pairs, ...identity, ...check }
      }
    })
  }
  return { castHits, ...(misses.length ? { castMisses } : {}) }
}
