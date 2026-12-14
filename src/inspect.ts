import { Box3, Matrix4, Vector3 } from 'three'
import type { Model } from './types.js'
export function inventory(model: Model, offset: number, limit: number, material?: string) {
  const point = new Vector3(),
    matrix = new Matrix4()
  const entries = Object.entries(model.objects).filter(
    ([, obj]) => material === undefined || obj.material === material,
  )
  const objects = entries.slice(offset, offset + limit).map(([name, obj]) => {
    const bounds = new Box3()
    const { positions, indices } = model.meshes[obj.mesh]
    matrix.fromArray(obj.matrix)
    for (let i = 0; i < positions.length; i += 3)
      bounds.expandByPoint(point.fromArray(positions, i).applyMatrix4(matrix))
    return {
      name,
      ...obj,
      triangles: indices.length / 3,
      bounds: { min: bounds.min.toArray(), max: bounds.max.toArray() },
    }
  })
  return { total: entries.length, objects }
}

// Inspect indexed source topology before any instance scaling or normal generation.
export function auditMesh({ positions, indices, normals }: import('./types.js').Geometry) {
  const count = positions.length / 3
  const edges = new Map<number, { uses: number; balance: number }>()
  let opposingCorners = 0,
    opposingTriangles = 0,
    degenerate = 0
  const examples: number[] = []
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3(),
    n = new Vector3()
  for (let i = 0; i < indices.length; i += 3) {
    a.fromArray(positions, 3 * indices[i])
    b.fromArray(positions, 3 * indices[i + 1]).sub(a)
    c.fromArray(positions, 3 * indices[i + 2]).sub(a)
    b.cross(c).normalize()
    if (!b.lengthSq()) degenerate++
    let opposing = false
    for (let j = 0; j < 3; j++) {
      const u = indices[i + j],
        v = indices[i + ((j + 1) % 3)]
      const key = Math.min(u, v) * count + Math.max(u, v)
      const edge = edges.get(key) ?? { uses: 0, balance: 0 }
      edge.uses++
      edge.balance += u < v ? 1 : -1
      edges.set(key, edge)
      if (
        normals &&
        n
          .fromArray(normals, 3 * u)
          .normalize()
          .dot(b) < -1e-6
      ) {
        opposingCorners++
        opposing = true
      }
    }
    if (opposing) {
      opposingTriangles++
      if (examples.length < 8) examples.push(i / 3)
    }
  }
  let boundary = 0,
    nonManifold = 0,
    windingConflicts = 0
  for (const { uses, balance } of edges.values()) {
    if (uses === 1) boundary++
    else if (uses > 2) nonManifold++
    else if (balance) windingConflicts++
  }
  return {
    vertices: count,
    triangles: indices.length / 3,
    degenerate,
    edges: { boundary, nonManifold, windingConflicts },
    normals: normals ? { opposingCorners, opposingTriangles, examples } : null,
  }
}
