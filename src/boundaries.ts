import { Vector3 } from 'three'
import { assetSchema, convex } from './assets.js'
import { nextCorner, topology } from './mesh.js'
import type { Geometry } from './types.js'

// Trace the missing face in reverse order to the existing boundary.
function loops(mesh: Geometry) {
  const { indices } = mesh
  const { edges, degenerate } = topology(mesh)
  if (degenerate) throw Error('Cannot cap degenerate meshes')
  const opposite = new Map<number, number>()
  const links = new Map<number, number>()
  for (const { uses, first, second } of edges.values()) {
    const a = indices[first],
      b = indices[nextCorner(first)]
    if (uses > 2 || (uses === 2 && a === indices[second]))
      throw Error('Check non-manifold edges or inconsistent winding before capping')
    if (uses !== 1) continue
    if (links.has(b)) throw Error('Branching boundary')
    links.set(b, a)
    opposite.set(b, indices[nextCorner(nextCorner(first))])
  }
  const seen = new Set<number>()
  const result: number[][] = []
  for (const start of links.keys()) {
    if (seen.has(start)) continue
    const loop: number[] = []
    let v = start
    do {
      if (seen.has(v) || !links.has(v)) throw Error('Ambiguous boundary')
      seen.add(v)
      loop.push(v)
      v = links.get(v)!
    } while (v !== start)
    result.push(loop)
  }
  return { all: result, opposite }
}

export function describeBoundaries(mesh: Geometry) {
  const { all } = loops(mesh)
  return {
    count: all.length,
    loops: all.slice(0, 64).map((ids) => ({
      vertex: ids.reduce((a, b) => Math.min(a, b)),
      edges: ids.length,
    })),
  }
}

export function capBoundaries(mesh: Geometry, vertices: number[]) {
  const pending = new Set(vertices)
  if (pending.size !== vertices.length) throw Error('Duplicate boundary selection')
  const positions = mesh.positions.slice(),
    indices = mesh.indices.slice()
  const point = (v: number) => new Vector3().fromArray(positions, v * 3)
  const { all, opposite } = loops(mesh)
  for (const ids of all) {
    const selected = ids.filter((v) => pending.has(v))
    if (!selected.length) continue
    if (selected.length !== 1) throw Error('Choose one vertex per boundary')
    pending.delete(selected[0])
    if (ids.length > 512 || !convex(ids.map(point)))
      throw Error('Expected a planar strictly convex boundary of up to 512 edges')
    // Do not fold a cap back onto an existing coplanar face, such as
    // the outer edge of an isolated sheet.
    const a = point(ids[0])
    const normal = point(ids[1]).sub(a).cross(point(ids[2]).sub(a)).normalize()
    for (const [i, v] of ids.entries()) {
      const start = point(v)
      const delta = point(opposite.get(v)!).sub(start)
      const inward = normal.clone().cross(point(ids[(i + 1) % ids.length]).sub(start))
      if (Math.abs(delta.dot(normal)) <= delta.length() * 1e-6 && delta.dot(inward) > 0)
        throw Error('Cap would overlap an adjacent face')
    }
    const center = new Vector3()
    for (const v of ids) center.add(point(v))
    const index = positions.length / 3
    center.divideScalar(ids.length).toArray(positions, positions.length)
    for (let i = 0; i < ids.length; i++) indices.push(ids[i], ids[(i + 1) % ids.length], index)
  }
  if (pending.size) throw Error('Unknown boundary vertex ' + [...pending].join(','))
  // Original normals do not cover the new fan. Fall back to flat shading
  // unless the caller also requested a crease angle in the same patch.
  return assetSchema.parse({
    ...(mesh.reference ? { reference: mesh.reference } : {}),
    positions,
    indices,
  })
}
