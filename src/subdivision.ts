import { z } from 'zod'
import { maxTriangles, maxVertices } from './assets.js'
import { cornerFans, edgeKey, nextCorner, recomputeNormals, topology } from './mesh.js'
import type { Geometry } from './types.js'

const vertex = z.int().nonnegative().lt(maxVertices)
export const subdivisionSchema = z.strictObject({
  levels: z
    .int()
    .min(1)
    .max(5)
    .describe('Loop subdivision steps. Each multiplies triangle count by four.'),
  creases: z
    .array(z.tuple([vertex, vertex]))
    .max(4096)
    .optional()
    .describe('Sharp edges by control vertex pair. Boundaries are always sharp.'),
  pinBoundary: z.boolean().optional().describe('Keep the original open border in place.'),
})
type Settings = z.infer<typeof subdivisionSchema>

// Every original vertex keeps its index. Each undirected control edge
// contributes one shared vertex, even where adjacent faces meet at a crease.
function refine(mesh: Geometry, sharp: Set<number>, pin: boolean, firstLevel: boolean) {
  const { positions: p, indices: f } = mesh
  const count = p.length / 3
  const data = topology(mesh)
  if (count + data.edges.size > maxVertices) throw Error('Subdivision exceeds vertex limit')
  if (firstLevel) {
    for (const key of sharp)
      if (!data.edges.has(key)) throw Error('Subdivision crease must reference an existing edge')
    const fan = cornerFans(f, data, 180)
    const seen = new Int32Array(count).fill(-1)
    for (let i = 0; i < f.length; i++) {
      const v = f[i]
      if (seen[v] !== -1 && seen[v] !== fan(i))
        throw Error('Subdivision requires a single face fan per vertex')
      seen[v] = fan(i)
    }
  }
  const positions = p.slice(),
    indices: number[] = []
  const middle = new Int32Array(f.length)
  const border = new Uint8Array(count)
  const neighbors = Array.from({ length: count }, () => [] as number[])
  const hard = Array.from({ length: count }, () => [] as number[])
  const children = new Set<number>()
  for (const [key, { first, second, uses }] of data.edges) {
    const a = f[first],
      b = f[nextCorner(first)]
    if (uses > 2 || (uses === 2 && a === f[second]))
      throw Error('Subdivision requires manifold edges with consistent winding')
    neighbors[a].push(b)
    neighbors[b].push(a)
    const v = positions.length / 3
    middle[first] = v
    if (uses === 2) middle[second] = v
    else border[a] = border[b] = 1
    if (uses === 1 || sharp.has(key)) {
      hard[a].push(b)
      hard[b].push(a)
      if (uses === 2) {
        children.add(edgeKey(a, v))
        children.add(edgeKey(v, b))
      }
      for (let d = 0; d < 3; d++) positions.push((p[3 * a + d] + p[3 * b + d]) / 2)
    } else {
      const c = f[nextCorner(nextCorner(first))],
        e = f[nextCorner(nextCorner(second))]
      if (c === e) throw Error('Subdivision rejects duplicate faces')
      for (let d = 0; d < 3; d++)
        positions.push((3 * (p[3 * a + d] + p[3 * b + d]) + p[3 * c + d] + p[3 * e + d]) / 8)
    }
  }
  for (let i = 0; i < count; i++) {
    const edges = hard[i]
    if ((pin && border[i]) || edges.length >= 3 || !neighbors[i].length) continue
    const ring = edges.length === 2 ? edges : neighbors[i]
    const n = ring.length
    const beta =
      edges.length === 2 ? 1 / 8 : (5 / 8 - (3 / 8 + Math.cos((2 * Math.PI) / n) / 4) ** 2) / n
    for (let d = 0; d < 3; d++) {
      let sum = 0
      for (const j of ring) sum += p[3 * j + d]
      positions[3 * i + d] = (1 - n * beta) * p[3 * i + d] + beta * sum
    }
  }
  for (let i = 0; i < f.length; i += 3) {
    const a = middle[i],
      b = middle[i + 1],
      c = middle[i + 2]
    indices.push(f[i], a, c, f[i + 1], b, a, f[i + 2], c, b, a, b, c)
  }
  return {
    mesh: { ...(mesh.reference ? { reference: mesh.reference } : {}), positions, indices },
    sharp: children,
  }
}

export function subdivide(mesh: Geometry, settings: Settings): Geometry {
  const { levels, creases = [], pinBoundary = false } = subdivisionSchema.parse(settings)
  if ((mesh.indices.length / 3) * 4 ** levels > maxTriangles)
    throw Error('Subdivision exceeds triangle limit')
  let sharp = new Set(creases.map(([a, b]) => edgeKey(a, b)))
  for (let level = 0; level < levels; level++) {
    const result = refine(mesh, sharp, pinBoundary, level === 0)
    mesh = result.mesh
    sharp = result.sharp
  }
  return recomputeNormals(mesh, 180, sharp)
}
