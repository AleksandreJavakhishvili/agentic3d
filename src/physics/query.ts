import { collider } from './collider.js'
import { Vector3 } from 'three'
import { z } from 'zod'
import type { PhysicsInput } from '../physics.js'
import { canCollide, layerList } from './layers.js'

const scalar = z.number().min(-1e9).max(1e9)
export const xyz = z.tuple([scalar, scalar, scalar])
const bodyName = z.string().min(1)
export const castFields = {
  from: bodyName
    .optional()
    .describe('Start relative to this collider center, skip self and respect mutual collision filters.'),
  origin: xyz
    .optional()
    .describe('World position in mm, or world-axis offset from the selected body. Defaults to zero.'),
  direction: xyz
    .refine((v) => v.some((n) => n !== 0), 'Expected nonzero direction')
    .describe('World direction, normalized automatically.'),
  maxDistance: z.number().positive().max(1e9).describe('Inclusive range in mm.'),
  layers: layerList.optional(),
  includeSensors: z
    .boolean()
    .optional()
    .describe('Include nonblocking rigid triggers in query targets.'),
  exclude: z.array(bodyName).max(64).optional(),
}

const base = z.strictObject(castFields)
export type Collider = ReturnType<typeof collider>
export type QueryWorld = {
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
  ) => (shape: Collider, range: number) => Hit | null,
) {
  const layers = new Set(instances.map((b) => b.config.layer ?? 'default'))
  const shapes = instances.map((b) => collider(b, poses[b.name]))
  return queries.map((q) => {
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
    const test = prepare(q, origin, direction, source === undefined ? undefined : shapes[source])
    let hit: (Hit & { body: string; layer: string }) | null = null
    // Instances are sorted by name, so exact ties keep the first body.
    for (let i = 0; i < instances.length; i++) {
      const { name, config } = instances[i]
      const layer = config.layer ?? 'default'
      if (
        i === source ||
        (config.sensor && !q.includeSensors) ||
        disabled.has(name) ||
        exclude.has(i) ||
        (q.layers && !q.layers.includes(layer))
      )
        continue
      if (source !== undefined && !canCollide(groups[source], groups[i])) continue

      const candidate = test(shapes[i], hit?.distance ?? q.maxDistance)
      if (candidate && (!hit || candidate.distance < hit.distance))
        hit = { body: name, layer, ...candidate }
    }
    return hit
  })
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
