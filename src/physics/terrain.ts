import { Triangle, type Vector3 } from 'three'
import type { Geometry } from '../types.js'

export type TerrainGrid = { rows: number; cols: number }

// Locate the first sample >= low and the first sample > high. Include
// both adjacent cells at exact grid lines, even after scale and rounding.
function cells(p: number[], axis: number, stride: number, count: number, center: number, reach: number) {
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
  return [Math.max(0, cut(center - reach, false) - 1), Math.min(count - 1, cut(center + reach, true))]
}

// shapeGeometry emits two consecutive top faces per cell, then two
// walls and one base triangle per perimeter segment. Shading can split
// vertex indices but preserves face order and original vertex positions.
// Like the closest point, the triangle is scratch storage for one iteration.
export function* terrainNearby(
  { positions: p, indices }: Geometry,
  { rows, cols }: TerrainGrid,
  center: Vector3,
  reach: number,
  closest: Vector3,
) {
  const [x0, x1] = cells(p, 0, 3, cols, center.x, reach)
  const [y0, y1] = cells(p, 1, 3 * cols, rows, center.y, reach)
  if (x0 >= x1 || y0 >= y1) return
  const triangle = new Triangle()
  function touches(i: number) {
    triangle.a.fromArray(p, 3 * indices[i])
    triangle.b.fromArray(p, 3 * indices[i + 1])
    triangle.c.fromArray(p, 3 * indices[i + 2])
    return triangle.closestPointToPoint(center, closest).distanceToSquared(center) <= reach * reach
  }
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = 6 * (y * (cols - 1) + x)
      if (touches(i)) yield triangle
      if (touches(i + 3)) yield triangle
    }
  }
  const width = cols - 1,
    height = rows - 1
  const offset = 6 * width * height
  const base = Math.abs(center.z - p[3 * cols * rows + 2]) <= reach
  // Walk only the wall segments bordering selected cells. Opposite
  // edges run in reverse order. The base fan spans the full footprint.
  function* wall(start: number, lo: number, hi: number) {
    for (let k = lo; k < hi; k++) {
      const i = offset + 9 * (start + k)
      if (touches(i)) yield triangle
      if (touches(i + 3)) yield triangle
    }
  }
  if (y0 === 0) yield* wall(0, x0, x1)
  if (x1 === width) yield* wall(width, y0, y1)
  if (y1 === height) yield* wall(width + height, width - x1, width - x0)
  if (x0 === 0) yield* wall(2 * width + height, height - y1, height - y0)
  if (base) for (let i = offset + 6; i < indices.length; i += 9) if (touches(i)) yield triangle
}
