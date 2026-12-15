import { Box3, Triangle, Vector3, type Ray } from 'three'
import type { Geometry } from '../types.js'

export type TerrainGrid = { rows: number; cols: number }

// Locate the first sample >= low and the first sample > high. Include
// both adjacent cells at exact grid lines, even after scale and rounding.
function cells(p: number[], axis: number, stride: number, count: number, low: number, high: number) {
  function cut(value: number, inclusive: boolean) {
    let left = 0,
      right = count
    while (left < right) {
      const mid = (left + right) >>> 1
      const x = p[axis + mid * stride]
      if (x < value || (inclusive && x === value)) left = mid + 1
      else right = mid
    }
    return left
  }
  return [Math.max(0, cut(low, false) - 1), Math.min(count - 1, cut(high, true))]
}

// shapeGeometry emits two consecutive top faces per cell, then two
// walls and one base triangle per perimeter segment. Shading can split
// vertex indices but preserves face order and original vertex positions.
type RaySpan = { ray: Ray; lo: number; hi: number; pad: number }
function* offsets(p: number[], { rows, cols }: TerrainGrid, { min, max }: Box3, span?: RaySpan) {
  const [x0, x1] = cells(p, 0, 3, cols, min.x, max.x)
  const [y0, y1] = cells(p, 1, 3 * cols, rows, min.y, max.y)
  if (x0 >= x1 || y0 >= y1) return
  for (let y = y0; y < y1; y++) {
    let left = x0,
      right = x1
    // A long diagonal ray may span the whole tile. Clip its X interval
    // to each row so the work grows with the path, not the tile area.
    if (span && x1 - x0 > 2 && span.ray.direction.y !== 0) {
      const {
        ray: { direction: d, origin: o },
        lo,
        hi,
        pad,
      } = span
      const a = (p[3 * cols * y + 1] - pad - o.y) / d.y
      const b = (p[3 * cols * (y + 1) + 1] + pad - o.y) / d.y
      const start = o.x + d.x * Math.max(lo, Math.min(a, b))
      const end = o.x + d.x * Math.min(hi, Math.max(a, b))
      ;[left, right] = cells(p, 0, 3, cols, Math.min(start, end) - pad, Math.max(start, end) + pad)
    }
    for (let x = left; x < right; x++) {
      const i = 6 * (y * (cols - 1) + x)
      yield i
      yield i + 3
    }
  }
  const width = cols - 1,
    height = rows - 1
  const offset = 6 * width * height
  const base = p[3 * cols * rows + 2]
  // Walk only the wall segments bordering selected cells. Opposite
  // edges run in reverse order. The base fan spans the full footprint.
  function* wall(start: number, lo: number, hi: number) {
    for (let k = lo; k < hi; k++) {
      const i = offset + 9 * (start + k)
      yield i
      yield i + 3
    }
  }
  if (y0 === 0) yield* wall(0, x0, x1)
  if (x1 === width) yield* wall(width, y0, y1)
  if (y1 === height) yield* wall(width + height, width - x1, width - x0)
  if (x0 === 0) yield* wall(2 * width + height, height - y1, height - y0)
  if (min.z <= base && max.z >= base)
    for (let i = offset + 6; i < offset + 18 * (width + height); i += 9) yield i
}

// Both triangle and face are scratch storage, valid until the next iteration.
export function* terrainFaces(
  { positions: p, indices }: Geometry,
  grid: TerrainGrid,
  bounds: Box3,
  span?: RaySpan,
) {
  const triangle = new Triangle()
  const face = { number: 0, triangle }
  for (const i of offsets(p, grid, bounds, span)) {
    triangle.a.fromArray(p, 3 * indices[i])
    triangle.b.fromArray(p, 3 * indices[i + 1])
    triangle.c.fromArray(p, 3 * indices[i + 2])
    face.number = i / 3
    yield face
  }
}

export function* terrainNearby(
  mesh: Geometry,
  grid: TerrainGrid,
  center: Vector3,
  reach: number,
  closest: Vector3,
) {
  const bounds = new Box3().expandByPoint(center).expandByScalar(reach)
  for (const { triangle } of terrainFaces(mesh, grid, bounds)) {
    if (triangle.closestPointToPoint(center, closest).distanceToSquared(center) <= reach * reach)
      yield triangle
  }
}

// The normalized tile fits a unit cube. Clip to its height before
// selecting cells. Downward hits on top precede the entire base fan.
export function terrainRay(mesh: Geometry, grid: TerrainGrid, ray: Ray, range: number) {
  const { origin, direction } = ray
  let lo = 0,
    hi = range
  const pad = 128 * Number.EPSILON * Math.max(1, origin.length())
  for (const axis of ['x', 'y', 'z'] as const) {
    const d = direction[axis],
      o = origin[axis]
    if (!d) {
      if (Math.abs(o) > 0.5 + pad) return
      continue
    }
    const a = (-0.5 - pad - o) / d,
      b = (0.5 + pad - o) / d
    lo = Math.max(lo, Math.min(a, b))
    hi = Math.min(hi, Math.max(a, b))
    if (lo > hi) return
  }
  const point = new Vector3()
  const bounds = new Box3()
    .expandByPoint(ray.at(lo, point))
    .expandByPoint(ray.at(hi, point))
    .expandByScalar(pad)
  const normal = new Vector3()
  let distance = Infinity,
    index = -1
  const wallStart = 2 * (grid.cols - 1) * (grid.rows - 1)
  for (const face of terrainFaces(mesh, grid, bounds, { ray, lo, hi, pad })) {
    if (index >= 0 && direction.z < 0 && face.number >= wallStart && (face.number - wallStart) % 3 === 2)
      break
    const { a, b, c } = face.triangle
    if (!ray.intersectTriangle(a, b, c, false, point)) continue
    const t = point.distanceTo(origin)
    if (t < distance) {
      distance = t
      index = face.number
      face.triangle.getNormal(normal)
    }
  }
  if (index >= 0 && distance <= range) return { distance, index, normal }
}
