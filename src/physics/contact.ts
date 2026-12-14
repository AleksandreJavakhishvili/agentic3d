import { type Quaternion, Vector3 } from 'three'

export type Shape = { position: Vector3; orientation: Quaternion; instance: { half: Vector3 } }
export type Manifold = { n: Vector3; overlap: number; points: Vector3[] }

export function axesOf(rotation: Quaternion) {
  return [0, 1, 2].map((i) => new Vector3().setComponent(i, 1).applyQuaternion(rotation))
}

export function corners(center: Vector3, u: Vector3, v: Vector3) {
  return [
    center.clone().sub(u).sub(v),
    center.clone().add(u).sub(v),
    center.clone().add(u).add(v),
    center.clone().sub(u).add(v),
  ]
}

// Clip a polygon, segment or point against dot(vertex, axis) <= limit.
export function clip(vertices: Vector3[], axis: Vector3, limit: number, tolerance = 0) {
  const result: Vector3[] = []
  let prev = vertices.at(-1)
  if (!prev) return result
  let a = prev.dot(axis) - limit
  for (const p of vertices) {
    const b = p.dot(axis) - limit
    if (a > tolerance !== b > tolerance)
      result.push(prev.clone().lerp(p, Math.max(0, Math.min(1, a / (a - b)))))
    if (b <= tolerance) result.push(p)
    prev = p
    a = b
  }
  return result
}
