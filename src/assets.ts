import { Vector3 } from 'three'
import { z } from 'zod'
import type { Geometry } from './types.js'

export const maxVertices = 100_000
export const maxTriangles = 200_000
const maxCoordinate = 1e12
const components = z
  .array(z.number().min(-maxCoordinate).max(maxCoordinate))
  .min(9)
  .max(3 * maxVertices)

function unit(v: Vector3) {
  const length = Math.hypot(v.x, v.y, v.z)
  return v.set(v.x / length, v.y / length, v.z / length)
}

export function assetBounds(positions: number[]) {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  positions.forEach((v, i) => {
    const axis = i % 3
    min[axis] = Math.min(min[axis], v)
    max[axis] = Math.max(max[axis], v)
  })
  return { min, extent: max.map((v, i) => v - min[i]) as [number, number, number] }
}

export function assetPlacement(positions: number[]) {
  const { min, extent } = assetBounds(positions)
  return {
    position: min.map((x, i) => x + extent[i] / 2) as [number, number, number],
    dimensions: extent,
  }
}

function centered(positions: number[], { min, extent }: ReturnType<typeof assetBounds>) {
  return positions.map((v, i) => {
    const axis = i % 3
    return extent[axis] ? (v - min[axis]) / extent[axis] - 0.5 : 0
  })
}

const origin = z.number().min(-maxCoordinate).max(maxCoordinate)
const span = z.number().min(0.001).max(10000)
export const referenceBounds = z
  .strictObject({
    min: z.tuple([origin, origin, origin]),
    extent: z.tuple([span, span, span]),
  })
  .describe('Fixed normalization bounds for edits that move outer faces')

export const assetSchema = z
  .strictObject({
    reference: referenceBounds.optional(),
    positions: components,
    indices: z
      .array(z.int().nonnegative().lt(maxVertices))
      .min(3)
      .max(3 * maxTriangles),
    normals: components.optional(),
  })
  .superRefine(({ positions, indices, normals, reference }, ctx) => {
    function fail(field: string, message: string) {
      ctx.addIssue({ code: 'custom', path: [field], message })
    }
    if (positions.length % 3) return fail('positions', 'Expected XYZ triples')
    if (indices.length % 3) return fail('indices', 'Expected triangle triples')
    if (indices.some((i) => i >= positions.length / 3))
      return fail('indices', 'Vertex index out of range')
    if (normals) {
      if (normals.length !== positions.length) return fail('normals', 'Expected one normal per vertex')
      for (let i = 0; i < normals.length; i += 3) {
        if (!Math.hypot(normals[i], normals[i + 1], normals[i + 2]))
          return fail('normals', 'Zero normal')
      }
    }
    // Check triangles at the precision used by the viewer and GLB export.
    const points = new Float32Array(centered(positions, reference ?? assetBounds(positions)))
    const a = new Vector3(),
      b = new Vector3(),
      c = new Vector3()
    for (let i = 0; i < indices.length; i += 3) {
      a.fromArray(points, 3 * indices[i])
      b.fromArray(points, 3 * indices[i + 1])
      c.fromArray(points, 3 * indices[i + 2])
      if (!b.sub(a).cross(c.sub(a)).lengthSq()) return fail('indices', 'Degenerate triangle')
    }
  })

type Asset = z.infer<typeof assetSchema>

export function assetGeometry(asset: Asset): Geometry {
  const box = asset.reference ?? assetBounds(asset.positions)
  const geometry: Geometry = {
    positions: centered(asset.positions, box),
    indices: asset.indices.slice(),
  }
  if (asset.normals) {
    // Inverse transpose of the per-axis normalization. Flat axes are only translated.
    const scale = new Vector3(...box.extent.map((v) => v || 1))
    const n = new Vector3()
    geometry.normals = []
    for (let i = 0; i < asset.normals.length; i += 3) {
      unit(n.fromArray(asset.normals, i)).multiply(scale)
      unit(n).toArray(geometry.normals, i)
    }
  }
  return geometry
}

// All other corners must lie strictly inside every directed edge. Checking
// only consecutive turns would also accept some self-intersecting polygons.
export function convex(points: Vector3[]) {
  const [a, b, c] = points
  const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize()
  const radius = Math.max(...points.map((p) => p.distanceTo(a)))
  const delta = new Vector3()
  if (points.some((p) => Math.abs(delta.subVectors(p, a).dot(normal)) > radius * 1e-6)) return false
  const inward = new Vector3()
  return points.every((p, i) => {
    const next = (i + 1) % points.length
    inward.crossVectors(normal, delta.subVectors(points[next], p))
    return points.every((q, j) => j === i || j === next || delta.subVectors(q, p).dot(inward) > 0)
  })
}

export function importOBJ(text: string): Asset {
  if (typeof text !== 'string' || text.length > 8_000_000)
    throw new Error('Expected OBJ text up to 8M characters')
  const vertices: Vector3[] = [],
    normals: Vector3[] = []
  let textures = 0
  const asset: Asset = { positions: [], indices: [] }
  const corners = new Map<string, number>()
  let hasNormals: boolean | undefined
  let line = 0
  function fail(message: string): never {
    throw new Error(`OBJ line ${line}: ${message}`)
  }
  function index(token: string, count: number) {
    if (!/^[+-]?\d+$/.test(token)) fail('Invalid index')
    const n = Number(token)
    const i = n < 0 ? count + n : n - 1
    if (i < 0 || i >= count) fail('Index out of range')
    return i
  }
  for (const [raw] of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    line++
    const content = raw.split('#', 1)[0].trim()
    if (!content) continue
    if (content.length > 16384) fail('Line too long')
    const [kind, ...args] = content.split(/\s+/)
    if (['o', 'g', 's', 'usemtl', 'mtllib'].includes(kind)) continue
    if (kind === 'v' || kind === 'vn' || kind === 'vt') {
      if (kind === 'vt' ? args.length < 1 || args.length > 3 : args.length !== 3)
        fail('Invalid component count')
      const values = args.map((token) => {
        if (
          !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(token) ||
          Math.abs(Number(token)) > maxCoordinate
        )
          fail('Invalid number')
        return Number(token)
      })
      if (kind === 'vt') textures++
      else {
        const v = new Vector3().fromArray(values)
        if (kind === 'vn' && !Math.hypot(v.x, v.y, v.z)) fail('Zero normal')
        if (kind === 'vn') normals.push(unit(v))
        else vertices.push(v)
      }
      if (Math.max(vertices.length, normals.length, textures) > maxVertices) fail('Too many records')
      continue
    }
    if (kind !== 'f') fail('Unsupported OBJ record')
    if (args.length < 3 || args.length > 256) fail('Expected 3 to 256 face corners')
    if (asset.indices.length / 3 + args.length - 2 > maxTriangles) fail('Too many triangles')
    const points: Vector3[] = []
    const face = args.map((token) => {
      const fields = token.split('/')
      if (fields.length > 3 || !fields.at(-1)) fail('Invalid face corner')
      const v = index(fields[0], vertices.length)
      if (fields[1]) index(fields[1], textures)
      const n = fields[2] ? index(fields[2], normals.length) : undefined
      hasNormals ??= n !== undefined
      if (hasNormals !== (n !== undefined)) fail('Inconsistent face normals')
      points.push(vertices[v])
      const key = `${v}/${n ?? ''}`
      let id = corners.get(key)
      if (id === undefined) {
        id = corners.size
        if (id >= maxVertices) fail('Too many mesh vertices')
        corners.set(key, id)
        vertices[v].toArray(asset.positions, 3 * id)
        if (n !== undefined) normals[n].toArray((asset.normals ??= []), 3 * id)
      }
      return id
    })
    if (face.length > 3 && !convex(points)) fail('Expected a planar convex polygon')
    for (let i = 1; i < face.length - 1; i++) asset.indices.push(face[0], face[i], face[i + 1])
  }
  return assetSchema.parse(asset)
}
