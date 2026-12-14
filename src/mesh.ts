import { Vector3 } from 'three'
import { assetSchema, maxVertices } from './assets.js'
import type { Geometry } from './types.js'

export const nextCorner = (corner: number) => (corner % 3 === 2 ? corner - 2 : corner + 1)

// Use source-space edges. A split index is a deliberate seam even if
// the positions coincide. Each corner owns the edge to its successor.
export function edgeKey(a: number, b: number) {
  return Math.min(a, b) * maxVertices + Math.max(a, b)
}
export function topology({ positions, indices }: Geometry) {
  const faces = new Float64Array(indices.length)
  const edges = new Map<number, { first: number; second: number; uses: number }>()
  let degenerate = 0
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3()
  for (let i = 0; i < indices.length; i += 3) {
    a.fromArray(positions, 3 * indices[i])
    b.fromArray(positions, 3 * indices[i + 1]).sub(a)
    c.fromArray(positions, 3 * indices[i + 2]).sub(a)
    b.cross(c).toArray(faces, i)
    if (!b.lengthSq()) degenerate++
    for (let j = i; j < i + 3; j++) {
      const u = indices[j],
        v = indices[nextCorner(j)]
      const key = edgeKey(u, v)
      const edge = edges.get(key)
      if (edge) {
        edge.second = j
        edge.uses++
      } else edges.set(key, { first: j, second: -1, uses: 1 })
    }
  }
  return { faces, edges, degenerate }
}

export function auditMesh(mesh: Geometry) {
  const { positions, indices, normals } = mesh
  const { faces, edges, degenerate } = topology(mesh)
  let opposingCorners = 0,
    opposingTriangles = 0
  const examples: number[] = []
  const face = new Vector3(),
    n = new Vector3()
  if (normals)
    for (let i = 0; i < indices.length; i += 3) {
      face.fromArray(faces, i).normalize()
      const prior = opposingCorners
      for (let j = i; j < i + 3; j++)
        if (
          n
            .fromArray(normals, 3 * indices[j])
            .normalize()
            .dot(face) < -1e-6
        )
          opposingCorners++
      if (prior !== opposingCorners) {
        opposingTriangles++
        if (examples.length < 8) examples.push(i / 3)
      }
    }
  let boundary = 0,
    nonManifold = 0,
    windingConflicts = 0
  for (const { uses, first, second } of edges.values()) {
    if (uses === 1) boundary++
    else if (uses > 2) nonManifold++
    else if (indices[first] === indices[second]) windingConflicts++
  }
  return {
    vertices: positions.length / 3,
    triangles: indices.length / 3,
    degenerate,
    edges: { boundary, nonManifold, windingConflicts },
    normals: normals ? { opposingCorners, opposingTriangles, examples } : null,
  }
}

export function cornerFans(
  corners: number[],
  { faces, edges }: ReturnType<typeof topology>,
  angle: number,
  sharp?: ReadonlySet<number>,
) {
  // Join the two corners at each end of a smooth manifold edge.
  const parent = Int32Array.from(corners, (_, i) => i)
  function root(i: number) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  const a = new Vector3(),
    b = new Vector3()
  const threshold = Math.cos((angle * Math.PI) / 180)
  if (angle > 0)
    for (const [key, { first, second, uses }] of edges) {
      if (sharp?.has(key) || uses !== 2 || corners[first] === corners[second]) continue
      a.fromArray(faces, first - (first % 3)).normalize()
      b.fromArray(faces, second - (second % 3)).normalize()
      if (a.dot(b) + 1e-12 < threshold) continue
      parent[root(first)] = root(nextCorner(second))
      parent[root(nextCorner(first))] = root(second)
    }
  return root
}
export function recomputeNormals(mesh: Geometry, angle: number, sharp?: ReadonlySet<number>): Geometry {
  const data = topology(mesh)
  const { faces, degenerate } = data
  if (degenerate) throw Error('Cannot shade a zero-area triangle')
  const corners = mesh.indices
  const root = cornerFans(corners, data, angle, sharp)
  const a = new Vector3()
  // Keep every original position (including unused bounds). Duplicate
  // a vertex only when an additional smoothing group needs its own normal.
  const positions = mesh.positions.slice()
  const used = new Uint8Array(positions.length / 3)
  const group = new Int32Array(corners.length).fill(-1)
  const normals = new Array<number>(positions.length).fill(0)
  const indices = corners.map((vertex, i) => {
    const fan = root(i)
    if (group[fan] === -1) {
      if (used[vertex]) {
        group[fan] = positions.length / 3
        a.fromArray(positions, vertex * 3).toArray(positions, positions.length)
        normals.push(0, 0, 0)
      } else {
        used[vertex] = 1
        group[fan] = vertex
      }
    }
    const index = group[fan]
    const face = i - (i % 3)
    for (let k = 0; k < 3; k++) normals[3 * index + k] += faces[face + k]
    return index
  })
  for (let i = 0; i < normals.length; i += 3) {
    if (i / 3 < used.length && !used[i / 3]) {
      normals[i + 2] = 1
      continue
    }
    a.fromArray(normals, i)
    if (!a.lengthSq()) throw Error('Face normals cancel. Check winding or use a smaller crease angle.')
    a.normalize().toArray(normals, i)
  }
  return assetSchema.parse({
    ...(mesh.reference ? { reference: mesh.reference } : {}),
    positions,
    indices,
    normals,
  })
}

// Search from smooth to sharp, keeping the first candidate that passes a
// second audit. Open boundaries are common on imported sheets and UV seams.
export function prepareNormals(
  assets: Record<string, Geometry>,
  reports = Object.keys(assets)
    .sort()
    .filter((name) => assets[name].normals)
    .map((name) => ({ name, ...auditMesh(assets[name]) })),
) {
  const repaired = { ...assets }
  const angles: [string, number][] = []
  const issues: { name: string; opposingTriangles: number; reason: string; addedVertices?: number }[] =
    []
  for (const before of reports) {
    const { name } = before
    const mesh = assets[name]
    const opposingTriangles = before.normals?.opposingTriangles
    if (!opposingTriangles) continue
    const issue = { name, opposingTriangles }
    if (before.degenerate || before.edges.nonManifold || before.edges.windingConflicts) {
      issues.push({ ...issue, reason: 'Review degeneracy, non-manifold edges or inconsistent winding' })
      continue
    }
    let reason = 'Opposing normals remain after recomputation'
    for (const angle of [120, 90, 60, 30]) {
      let candidate: Geometry
      try {
        candidate = recomputeNormals(mesh, angle)
      } catch {
        reason = 'Could not rebuild normals within mesh limits'
        continue
      }
      const after = auditMesh(candidate)
      if (after.normals!.opposingTriangles) continue
      repaired[name] = candidate
      angles.push([name, angle])
      issues.push({ ...issue, reason: 'Verified', addedVertices: after.vertices - before.vertices })
      reason = ''
      break
    }
    if (reason) issues.push({ ...issue, reason })
  }
  return { repaired, normalPlan: { issues, changes: { recomputeNormals: Object.fromEntries(angles) } } }
}
