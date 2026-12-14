import { Box3, Matrix4, Vector3 } from 'three'
import { maxVertices } from './assets.js'
import { auditMesh } from './mesh.js'
import { surface, split, type Tree } from './triangle-tree.js'
import type { Geometry, Model } from './types.js'
// Rejoin split shading/UV seams, including the roundoff at primitive poles.
export function shell(source: Geometry, matrix: number[], name: string) {
  const lookup = new Map<string, number>()
  const positions: number[] = []
  const indices = source.indices.map((i) => {
    const p = source.positions.slice(i * 3, i * 3 + 3)
    const key = p.map((x) => Math.round(x * 1e9)).join(',')
    let index = lookup.get(key)
    if (index === undefined) {
      index = positions.length / 3
      lookup.set(key, index)
      positions.push(...p)
    }
    return index
  })
  if (lookup.size > maxVertices) throw Error('Too many vertices for closed mesh')
  const audit = auditMesh({ positions, indices })
  if (audit.degenerate || Object.values(audit.edges).some(Boolean))
    throw Error('Expected closed consistently wound meshes: ' + name)
  const transform = new Matrix4().fromArray(matrix)
  const points: Vector3[] = []
  for (let i = 0; i < positions.length; i += 3)
    points.push(new Vector3().fromArray(positions, i).applyMatrix4(transform))
  return { points, indices }
}

// Rasterize triangles onto YZ. A half-open edge rule counts shared
// edges just once. Compute each edge in a canonical order for exact ties.
export function edge(a: Vector3, b: Vector3, y: number, z: number): number {
  if (a.y > b.y || (a.y === b.y && a.z > b.z)) return -edge(b, a, y, z)
  return (b.y - a.y) * (z - a.z) - (b.z - a.z) * (y - a.y)
}
function accepts(a: Vector3, b: Vector3, v: number) {
  return v > 0 || (v === 0 && (a.y < b.y || (a.y === b.y && a.z < b.z)))
}

// Call with a positive projected area.
export function crossingX(a: Vector3, b: Vector3, c: Vector3, y: number, z: number) {
  const u = edge(b, c, y, z),
    v = edge(c, a, y, z),
    w = edge(a, b, y, z)
  if (!accepts(b, c, u) || !accepts(c, a, v) || !accepts(a, b, w)) return
  return (a.x * u + b.x * v + c.x * w) / (u + v + w)
}

// A connected box intersects a closed volume if it crosses a boundary
// or lies entirely inside. In the second case its center suffices.
function boundary(node: Tree, box: Box3): boolean {
  if (!box.intersectsBox(node.bounds)) return false
  if (node.faces.length <= 8) return node.faces.some(({ triangle }) => box.intersectsTriangle(triangle))
  const [a, b] = split(node)
  return boundary(a, box) || boundary(b, box)
}
function winding(node: Tree, p: Vector3): number {
  const { min, max } = node.bounds
  if (p.x > max.x || p.y < min.y || p.y > max.y || p.z < min.z || p.z > max.z) return 0
  if (node.faces.length > 8) {
    const [a, b] = split(node)
    return winding(a, p) + winding(b, p)
  }
  let sum = 0
  for (const {
    triangle: { a, b, c },
  } of node.faces) {
    const sign = Math.sign(edge(a, b, c.y, c.z))
    if (!sign) continue
    const x = sign > 0 ? crossingX(a, b, c, p.y, p.z) : crossingX(a, c, b, p.y, p.z)
    if (x !== undefined && x > p.x) sum += sign
  }
  return sum
}

export function solidReader(model: Model) {
  const cache = new Map<string, Tree>()
  const center = new Vector3()
  return (name: string) => {
    let tree = cache.get(name)
    if (!tree) {
      const obj = model.objects[name]
      if (!obj) throw Error('Unknown solid ' + name)
      tree = surface(shell(model.meshes[obj.mesh], obj.matrix, name), name)
      cache.set(name, tree)
    }
    const root = tree
    return (box: Box3) =>
      root.bounds.intersectsBox(box) &&
      (boundary(root, box) || winding(root, box.getCenter(center)) !== 0)
  }
}
