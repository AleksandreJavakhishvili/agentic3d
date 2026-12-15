import type { meshReader } from './mesh-reader.js'
import { collider } from './collider.js'
import { Vector3 } from 'three'
import { z } from 'zod'
import type { PhysicsInput } from '../physics.js'
import { canCollide, layerList } from './layers.js'

const scalar = z.number().min(-1e9).max(1e9)
export const xyz = z.tuple([scalar, scalar, scalar])
export const directionField = xyz.refine((v) => v.some((n) => n !== 0), 'Expected nonzero direction')
export function unitDirection([x, y, z]: z.output<typeof xyz>) {
  const scale = Math.max(Math.abs(x), Math.abs(y), Math.abs(z))
  return new Vector3(x / scale, y / scale, z / scale).normalize()
}
const bodyName = z.string().min(1)
export const targetSurface = z
  .enum(['collider', 'mesh'])
  .optional()
  .describe(
    'Use fitted colliders by default or intersect the triangles of rigid scene parts at the sampled pose.',
  )
export const castFields = {
  from: bodyName
    .optional()
    .describe('Start relative to this collider center, skip self and respect mutual collision filters.'),
  space: z
    .enum(['world', 'local'])
    .optional()
    .describe(
      'World axes by default. Local requires from and rotates offsets, directions and explicit probes with the current body orientation.',
    ),
  origin: xyz
    .optional()
    .describe(
      'World position in mm, or offset in the selected axes from the source collider center. Defaults to zero.',
    ),
  direction: directionField.describe('Direction in the selected axes, normalized automatically.'),
  maxDistance: z.number().positive().max(1e9).describe('Inclusive range in mm.'),
  layers: layerList.optional(),
  includeSensors: z
    .boolean()
    .optional()
    .describe('Include nonblocking rigid triggers in query targets.'),
  exclude: z.array(bodyName).max(64).optional(),
}

const base = z.strictObject(castFields)
export const sourceSpace = {
  check: (q: Pick<z.output<typeof base>, 'from' | 'space'>) =>
    q.space !== 'local' || q.from !== undefined,
  message: 'Local queries require from',
}
export type Collider = ReturnType<typeof collider>
export type HitIdentity = { body: string; layer: string; part?: string; sourcePart?: string }
export type QueryWorld = {
  meshQueries?: ReturnType<typeof meshReader>
  instances: PhysicsInput['instances']
  poses: Record<string, number[]>
  groups: number[]
  disabled: ReadonlySet<string>
  index: (name: string) => number
}

export function queryBatch<Query extends z.output<typeof base>, Hit extends { distance: number }>(
  queries: Query[],
  { instances, poses, groups, disabled, index }: QueryWorld,
  prepare: (
    q: Query,
    origin: Vector3,
    direction: Vector3,
    source?: Collider,
  ) => (shape: Collider, range: number, targetName: string, sourcePart?: string) => Hit | null,
  sweepSource?: (q: Query) => boolean,
  measure: (q: Query, hit?: Hit) => number = (q, hit) => hit?.distance ?? q.maxDistance,
) {
  const layers = new Set(instances.map((b) => b.config.layer ?? 'default'))
  const shapes = instances.map((b) => collider(b, poses[b.name], poses[b.owner]))
  return queries.map((q) => {
    const source = q.from === undefined ? undefined : index(q.from)
    const exclude = new Set(q.exclude?.map((name) => instances[index(name)].owner))
    for (const name of q.layers ?? [])
      if (!layers.has(name)) throw Error('Unknown collision layer ' + name)
    if (q.from && disabled.has(q.from)) return null
    const offset = new Vector3(...(q.origin ?? [0, 0, 0]))
    const direction = unitDirection(q.direction)
    // Mount on the root once. Compound members translate together even
    // when their fitted shapes have different orientations.
    if (source !== undefined && q.space === 'local') {
      const rotation = shapes[source].rotation
      offset.applyQuaternion(rotation)
      direction.applyQuaternion(rotation).normalize()
    }
    const probes =
      source !== undefined && sweepSource?.(q)
        ? instances.flatMap((b, i) => (b.owner === q.from ? [i] : []))
        : [source]
    const tests = probes.map((i) => {
      const start = i === undefined ? offset : offset.clone().add(shapes[i].center)
      return {
        test: prepare(q, start, direction, i === undefined ? undefined : shapes[i]),
        sourcePart: i !== undefined && i !== source ? instances[i].name : undefined,
      }
    })
    let hit: (Hit & HitIdentity) | null = null
    let limit = measure(q)
    // Instances are sorted by name, so exact ties keep the first body.
    for (let i = 0; i < instances.length; i++) {
      const { name, config, owner } = instances[i]
      const layer = config.layer ?? 'default'
      if (
        owner === q.from ||
        (config.sensor && !q.includeSensors) ||
        disabled.has(name) ||
        exclude.has(owner) ||
        (q.layers && !q.layers.includes(layer))
      )
        continue
      if (source !== undefined && !canCollide(groups[source], groups[i])) continue

      for (const { test, sourcePart } of tests) {
        const candidate = test(shapes[i], limit, name, sourcePart)
        if (!candidate) continue
        const value = measure(q, candidate)
        if (!hit || value < limit) {
          limit = value
          hit = {
            body: owner,
            ...(owner !== name ? { part: name } : {}),
            ...(sourcePart ? { sourcePart } : {}),
            layer,
            ...candidate,
          }
        }
      }
    }
    return hit
  })
}

// Work in relative coordinates before rotating a ray or constructing a
// support function. Direction is unit length, including for relative paths.
export function segmentDistance(origin: Vector3, direction: Vector3, range: number, center: Vector3) {
  const x = center.x - origin.x,
    y = center.y - origin.y,
    z = center.z - origin.z
  const t = Math.max(0, Math.min(range, x * direction.x + y * direction.y + z * direction.z))
  return Math.sqrt((x - t * direction.x) ** 2 + (y - t * direction.y) ** 2 + (z - t * direction.z) ** 2)
}

// The fitted half diagonal encloses every primitive, including round shapes.
// Keep the convex solver's grazing allowance plus padding for long rays.
export function candidateDistance(
  origin: Vector3,
  direction: Vector3,
  range: number,
  target: Collider,
  bound = 0,
) {
  const extent = target.half.length() + bound
  const pad = 1e-9 * Math.max(1, extent) + 128 * Number.EPSILON * (range + extent)
  const distance = segmentDistance(origin, direction, range, target.center)
  return distance > extent + pad ? null : distance
}

export function sphereDistance(origin: Vector3, direction: Vector3, radius: number) {
  // Project before squaring to retain small offsets on long rays.
  const center = -origin.dot(direction)
  const perpendicular = origin.clone().addScaledVector(direction, center)
  const delta = radius ** 2 - perpendicular.lengthSq()
  if (delta < 0) return Infinity
  const half = Math.sqrt(delta)
  const t = center >= half ? center - half : center + half
  if (t < 0) return Infinity
  return t
}
