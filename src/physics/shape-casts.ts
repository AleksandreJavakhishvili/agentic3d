import { Quaternion, Vector3 } from 'three'
import { z } from 'zod'
import { localPose } from '../pose.js'
import {
  castFields,
  sourceSpace,
  queryBatch,
  candidateDistance,
  xyz,
  type Collider,
  type HitIdentity,
  type QueryWorld,
} from './query.js'
import {
  castBounds,
  sweepSeparation,
  checkOverlap,
  type OverlapCheck,
  type CastBounds,
} from './cast-bounds.js'
import { sweepConvex, type Convex, type CastContact } from './convex-cast.js'

const size = z.number().positive().max(1e6)
const rotation = xyz
  .optional()
  .describe('XYZ rotation in degrees in the selected query space. Cylinders and capsules use local Z.')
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
        direction: castFields.direction
          .optional()
          .describe('Direction in the selected axes. Omit for a stationary probe.'),
        maxDistance: z
          .number()
          .nonnegative()
          .max(1e9)
          .describe(
            'Travel in mm. Zero checks overlap at the current pose or watches a stationary volume with durationSeconds.',
          ),
        durationSeconds: z
          .number()
          .positive()
          .max(60)
          .optional()
          .describe(
            'Time to travel maxDistance. Extrapolate target centers at current velocity with fixed orientations. Omit for a frozen scene.',
          ),
        verify: z
          .boolean()
          .optional()
          .describe('Bracket hits and check first contact or full path separation in cast reports.'),
        shape: shape
          .optional()
          .describe(
            'Omit to sweep the current collider of from. Explicit probes use the selected query space.',
          ),
        margin: z
          .number()
          .nonnegative()
          .max(1e6)
          .optional()
          .describe('Extra clearance around the probe in mm.'),
      })
      .refine(sourceSpace.check, sourceSpace.message)
      .refine((q) => q.maxDistance === 0 || q.direction !== undefined, 'Moving probes require direction')
      .refine((q) => q.from !== undefined || q.shape !== undefined, 'Specify from or shape'),
  )
  .min(1)
  .max(32)
  .describe(
    'Sweep convex shapes against rigid bodies. Returns nearest hits in order or null for misses.',
  )
export type ShapeCast = z.input<typeof castsSchema>[number]
type ReportBounds = CastBounds & { lowerSeconds?: number; upperSeconds?: number }
type ShapeHitWithoutIdentity = CastContact & {
  timeSeconds?: number
  bounds?: ReportBounds
  overlap?: OverlapCheck
}
export type ShapeHit = ShapeHitWithoutIdentity & HitIdentity & { order?: CastOrder }
type Separation = NonNullable<ReturnType<typeof sweepSeparation>>
export type CastOrder =
  | { status: 'first'; others: number; limiting?: HitIdentity & Separation }
  | { status: 'unresolved'; reason: 'unbounded hit' | 'range boundary' }
  | {
      status: 'earlier' | 'ambiguous' | 'unresolved'
      others: number
      competitor: HitIdentity & { bounds: ReportBounds; overlap?: OverlapCheck }
    }

function ball(radius: number): Convex {
  return { ball: true, radius, bound: radius, support: () => new Vector3() }
}
function solid(half: Vector3, rotation: Quaternion, box: boolean): Convex {
  const inverse = rotation.clone().invert()
  const radius = Math.max(half.x, half.y)
  return {
    box: box ? { half, rotation, inverse } : undefined,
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
function probe(s: z.output<typeof shape>, mount?: Quaternion): Convex {
  if (s.type === 'sphere') return ball(s.radius)
  const rotation = new Quaternion().setFromRotationMatrix(
    localPose({ position: [0, 0, 0], rotation: s.rotation }),
  )
  if (mount) rotation.premultiply(mount).normalize()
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
function parseCasts(queries: ShapeCast[]) {
  return castsSchema.parse(queries).map((q) => ({
    ...q,
    // A stationary pair still needs a unit axis for the separation search.
    direction: q.direction ?? ([1, 0, 0] as [number, number, number]),
  }))
}
type Query = ReturnType<typeof parseCasts>[number]
function movingShape(query: Query, source?: Collider) {
  const moving = query.shape
    ? probe(query.shape, query.space === 'local' ? source?.rotation : undefined)
    : fitted(source!)
  moving.radius += query.margin ?? 0
  moving.bound += query.margin ?? 0
  return moving
}

type CastWorld = QueryWorld & { velocityAt(name: string, center: Vector3): Vector3 }

// A stationary probe travels zero mm for every candidate. Use elapsed seconds
// for both the nearest-hit search and its independent ordering check in that case.
function limitOf(q: Query, hit?: ShapeHitWithoutIdentity) {
  return q.maxDistance === 0 && q.durationSeconds !== undefined
    ? (hit?.timeSeconds ?? q.durationSeconds)
    : (hit?.distance ?? q.maxDistance)
}

const initialBounds = { status: 'unresolved', reason: 'initial contact', iterations: 0 } as const

function intervalOf(q: Query, bounds?: ReportBounds, overlap?: OverlapCheck) {
  // Initial contact has no preceding separated pose. A shared point still
  // establishes contact at the earliest allowed time.
  if (overlap?.status === 'touching' || overlap?.status === 'overlap') return { lower: 0, upper: 0 }
  if (bounds?.status !== 'bounded') return
  return q.maxDistance
    ? { lower: bounds.lowerMm, upper: bounds.upperMm }
    : { lower: bounds.lowerSeconds!, upper: bounds.upperSeconds! }
}

function targetPath(q: Query, direction: Vector3, world: CastWorld, name: string, center: Vector3) {
  if (q.durationSeconds === undefined) return
  const travel = world.velocityAt(name, center).multiplyScalar(q.durationSeconds)
  if (q.maxDistance && travel.x === 0 && travel.y === 0 && travel.z === 0) return
  const delta = direction.clone().multiplyScalar(q.maxDistance).sub(travel)
  const length = Math.hypot(delta.x, delta.y, delta.z)
  if (!Number.isFinite(length)) throw Error('Nonfinite relative cast path')
  const fraction = (mm: number) => (length ? mm / length : 0)
  const limit = limitOf(q)
  return {
    relativeScale: length / limit,
    axis: length ? delta.set(delta.x / length, delta.y / length, delta.z / length) : direction,
    range: (value: number) => length * (value / limit),
    fraction,
    point: (p: [number, number, number], mm: number) =>
      new Vector3(...p).addScaledVector(travel, fraction(mm)).toArray(),
  }
}

function worldBounds(q: Query, bounds: CastBounds, path: ReturnType<typeof targetPath>): ReportBounds {
  if (bounds.status !== 'bounded' || q.durationSeconds === undefined) return bounds
  const fraction = path?.fraction ?? ((mm: number) => mm / q.maxDistance)
  const lower = fraction(bounds.lowerMm),
    upper = fraction(bounds.upperMm)
  return {
    ...bounds,
    lowerMm: path ? q.maxDistance * lower : bounds.lowerMm,
    upperMm: path ? q.maxDistance * upper : bounds.upperMm,
    lowerSeconds: q.durationSeconds * lower,
    upperSeconds: q.durationSeconds * upper,
    witnessPoint: path ? path.point(bounds.witnessPoint, bounds.upperMm) : bounds.witnessPoint,
  }
}

function hits(queries: Query[], world: CastWorld): (ShapeHit | null)[] {
  return queryBatch(
    queries,
    world,
    (query, origin, direction, source) => {
      const moving = movingShape(query, source)
      return (target, range, name) => {
        const path = targetPath(query, direction, world, name, target.center)
        const axis = path?.axis ?? direction
        const travel = path?.range(range) ?? range
        const closest = candidateDistance(origin, axis, travel, target, moving.bound)
        if (closest === null) return null
        const fixed = fitted(target)
        const hit = sweepConvex(moving, origin, axis, fixed, target.center, travel, closest)
        if (!hit) return null
        const result: ShapeHitWithoutIdentity = hit
        if (query.durationSeconds !== undefined)
          result.timeSeconds =
            query.durationSeconds *
            (path ? path.fraction(hit.distance) : hit.distance / query.maxDistance)
        if (path) {
          if (hit.point) result.point = path.point(hit.point, hit.distance)
          result.distance = query.maxDistance * path.fraction(hit.distance)
          result.center = origin.clone().addScaledVector(direction, result.distance).toArray()
        }
        if (query.verify && hit.initialContact)
          result.overlap = checkOverlap(moving, origin, fixed, target.center)
        if (query.verify)
          result.bounds = hit.initialContact
            ? { ...initialBounds }
            : worldBounds(
                query,
                castBounds(moving, origin, axis, fixed, target.center, path?.relativeScale),
                path,
              )
        return result
      }
    },
    (q) => !q.shape,
    limitOf,
  )
}

export function prepareShapes(queries: ShapeCast[]) {
  const batch = parseCasts(queries)
  return (world: CastWorld) => hits(batch, world)
}

export type MissCheck = { pairs: number } & (
  { status: 'empty' | 'disabled' } | (HitIdentity & ({ status: 'unresolved' } | Separation))
)

export function castReport(queries: ShapeCast[], world: CastWorld) {
  const parsed = parseCasts(queries)
  const castHits = hits(parsed, world)
  const checks = parsed.flatMap((q, i) => {
    if (!q.verify) return []
    const hit = castHits[i]
    const chosen = intervalOf(q, hit?.bounds, hit?.overlap)
    const limit = chosen?.upper ?? limitOf(q)
    if (hit && (!chosen || limit > limitOf(q))) {
      hit.order = {
        status: 'unresolved',
        reason: chosen ? 'range boundary' : 'unbounded hit',
      }
      return []
    }
    return [{ ...q, i, pairs: 0, hit, limit, chosen }]
  })
  const castMisses: (MissCheck | null)[] = parsed.map(() => null)
  if (checks.length) {
    // Exclude only the selected pair, including the source and target members.
    // The other pairs must be clear through the upper end of the hit interval.
    const weakest = queryBatch(
      checks,
      world,
      (q, origin, direction, source) => {
        const moving = movingShape(q, source)
        return (target, _range, name, sourcePart) => {
          const hit = q.hit
          if (hit && (hit.part ?? hit.body) === name && hit.sourcePart === sourcePart) return null
          q.pairs++
          const fixed = fitted(target)
          const path = targetPath(q, direction, world, name, target.center)
          const axis = path?.axis ?? direction
          const s = sweepSeparation(
            moving,
            origin,
            axis,
            fixed,
            target.center,
            path?.range(q.limit) ?? q.limit,
          )
          // Rank by gap. An unseparated pair takes precedence over any positive gap.
          if (s) return { distance: s.gapMm, check: s }
          if (hit?.initialContact) {
            const overlap = checkOverlap(moving, origin, fixed, target.center)
            return {
              distance: 0,
              check: { status: 'unresolved' as const, bounds: { ...initialBounds }, overlap },
            }
          }
          const bounds = hit
            ? worldBounds(
                q,
                castBounds(moving, origin, axis, fixed, target.center, path?.relativeScale),
                path,
              )
            : undefined
          return { distance: 0, check: { status: 'unresolved' as const, bounds } }
        }
      },
      (q) => !q.shape,
    )
    checks.forEach(({ i, pairs, from, hit, chosen }, j) => {
      const result = weakest[j]
      if (!result) {
        if (hit) hit.order = { status: 'first', others: 0 }
        else castMisses[i] = { pairs, status: from && world.disabled.has(from) ? 'disabled' : 'empty' }
        return
      }
      const { distance, check, ...identity } = result
      if (!hit) {
        castMisses[i] = { pairs, ...identity, ...check }
      } else if (check.status === 'separated') {
        hit.order = { status: 'first', others: pairs, limiting: { ...identity, ...check } }
      } else {
        const bounds = check.bounds!
        const overlap = check.overlap
        const other = intervalOf(parsed[i], bounds, overlap)
        let status: 'earlier' | 'ambiguous' | 'unresolved' = 'unresolved'
        if (chosen && other) {
          if (other.upper < chosen.lower) status = 'earlier'
          else if (other.lower <= chosen.upper) status = 'ambiguous'
        }
        hit.order = {
          status,
          others: pairs,
          competitor: { ...identity, bounds, ...(overlap ? { overlap } : {}) },
        }
      }
    })
  }
  return { castHits, ...(checks.some((q) => !q.hit) ? { castMisses } : {}) }
}
