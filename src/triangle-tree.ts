import type { Geometry } from './types.js'
import { Box3, type Ray, Triangle, Vector3 } from 'three'
export type Face = { number: number; triangle: Triangle; center: Vector3 }
export type Tree = { bounds: Box3; faces: Face[]; children?: [Tree, Tree] }

function tree(faces: Face[]): Tree {
  const bounds = new Box3()
  fit(bounds, faces)
  return { bounds, faces }
}
function fit(bounds: Box3, faces: Face[]) {
  bounds.makeEmpty()
  for (const {
    triangle: { a, b, c },
  } of faces)
    bounds.expandByPoint(a).expandByPoint(b).expandByPoint(c)
}
export function surface(
  { points, indices }: { points: Vector3[]; indices: ArrayLike<number> },
  name: string,
) {
  const faces: Face[] = []
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = new Triangle(points[indices[i]], points[indices[i + 1]], points[indices[i + 2]])
    if (triangle.getArea() > 0)
      faces.push({ number: i / 3, triangle, center: triangle.getMidpoint(new Vector3()) })
  }
  if (!faces.length) throw Error('No measurable surface for ' + name)
  return tree(faces)
}

// Build only those branches that survive the nearest-distance bound.
export function split(node: Tree) {
  if (!node.children) {
    const span = node.bounds.getSize(new Vector3())
    const axis = span.x >= span.y && span.x >= span.z ? 'x' : span.y >= span.z ? 'y' : 'z'
    const faces = node.faces.sort((a, b) => a.center[axis] - b.center[axis])
    const mid = faces.length >> 1
    node.children = [tree(faces.slice(0, mid)), tree(faces.slice(mid))]
  }
  return node.children
}

export function lowerBound(a: Box3, b: Box3) {
  const x = Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x)
  const y = Math.max(0, a.min.y - b.max.y, b.min.y - a.max.y)
  const z = Math.max(0, a.min.z - b.max.z, b.min.z - a.max.z)
  return x * x + y * y + z * z
}

// Dynamic meshes retain their split topology. Only leaf bounds need vertices.
export function refit(node: Tree) {
  if (!node.children) fit(node.bounds, node.faces)
  else {
    const [a, b] = node.children
    refit(a)
    refit(b)
    node.bounds.copy(a.bounds).union(b.bounds)
  }
}

export function indexedSurface({ positions, indices }: Geometry) {
  const points: Vector3[] = []
  for (let i = 0; i < positions.length; i += 3) points.push(new Vector3().fromArray(positions, i))
  return surface({ points, indices }, 'mesh')
}

// Mesh-space queries share vertex storage, splitting only branches a ray
// visits. Use the same traversal order as the diamond reference tracer for
// exact edge ties. An exclusive epsilon skips self hits during reflection.
export function triangleTree(geometry: Geometry) {
  const root = indexedSurface(geometry)
  const point = new Vector3()
  function hit(ray: Ray, epsilon = -1) {
    let nearest: Face | undefined
    let distance = Infinity
    function visit(node: Tree) {
      if (!ray.intersectBox(node.bounds, point)) return
      if (!node.bounds.containsPoint(ray.origin) && point.distanceTo(ray.origin) > distance) return
      if (node.faces.length > 6) {
        const [left, right] = split(node)
        visit(left)
        visit(right)
        return
      }
      for (const face of node.faces) {
        const { a, b, c } = face.triangle
        if (!ray.intersectTriangle(a, b, c, false, point)) continue
        const t = point.distanceTo(ray.origin)
        if (t > epsilon && t < distance) {
          distance = t
          nearest = face
        }
      }
    }
    visit(root)
    return (
      nearest && { distance, index: nearest.number, normal: nearest.triangle.getNormal(new Vector3()) }
    )
  }
  return { bounds: root.bounds, hit, root }
}
