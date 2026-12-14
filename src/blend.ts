import { recomputeNormals } from './mesh.js'
import { Vector3 } from 'three'
import { assetSchema, maxVertices } from './assets.js'
import type { Blend } from './modeling.js'

// A polynomial smooth minimum can lower the minimum distance by at most
// smooth, even across repeated unions. Leave an extra layer of empty cells.
export function blendGrid({ strokes, resolution, smooth }: Blend) {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity]
  let smallest = Infinity
  for (const { start, end, radius, endRadius = radius } of strokes) {
    smallest = Math.min(smallest, radius, endRadius)
    for (let d = 0; d < 3; d++) {
      min[d] = Math.min(min[d], start[d] - radius, end[d] - endRadius)
      max[d] = Math.max(max[d], start[d] + radius, end[d] + endRadius)
    }
  }
  const grid = fieldGrid(min, max, resolution, smooth)
  const { step } = grid
  if (smallest < 1.5 * step) throw Error('Blend strokes too thin. Increase resolution or radius')
  return grid
}

export function fieldGrid(min: number[], max: number[], resolution: number, smooth: number) {
  const span = max.map((v, i) => v - min[i])
  const step = Math.max(...span) / resolution
  if (smooth > (step * resolution) / 4) throw Error('Blend distance exceeds a quarter of the shape span')
  const origin = min.map((v) => v - smooth - step)
  const count = span.map((v) => Math.ceil((v + 2 * smooth) / step) + 3)
  return { origin, count, step }
}

// Minimize distance to a sphere moving along a segment with linearly
// changing radius. A sufficiently steep taper is just the larger sphere.
function field({ strokes, smooth }: Blend) {
  const brushes = strokes.map(({ start, end, radius, endRadius = radius }) => {
    const axis = new Vector3(...end).sub(new Vector3(...start))
    const length = axis.length(),
      dr = endRadius - radius
    if (Math.abs(dr) >= length) {
      const [a, b, c] = dr > 0 ? end : start
      return (x: number, y: number, z: number) =>
        Math.sqrt((x - a) ** 2 + (y - b) ** 2 + (z - c) ** 2) - Math.max(radius, endRadius)
    }
    axis.normalize()
    const slope = dr / length,
      lean = slope / Math.sqrt(1 - slope * slope)
    const [a, b, c] = start
    return (x: number, y: number, z: number) => {
      x -= a
      y -= b
      z -= c
      const along = x * axis.x + y * axis.y + z * axis.z
      const radial2 = Math.max(0, x * x + y * y + z * z - along * along)
      const t = Math.max(0, Math.min(length, along + lean * Math.sqrt(radial2)))
      return Math.sqrt(radial2 + (along - t) ** 2) - radius - t * slope
    }
  })
  return (x: number, y: number, z: number) => {
    let d = brushes[0](x, y, z)
    for (let i = 1; i < brushes.length; i++) {
      const b = brushes[i](x, y, z)
      d = smoothUnion(d, b, smooth)
    }
    return d
  }
}

export function smoothUnion(a: number, b: number, smooth: number) {
  const h = Math.max(0, smooth - Math.abs(a - b))
  return Math.min(a, b) - (h ? (h * h) / (4 * smooth) : 0)
}

// A checkerboard face would give one mesh edge four incident triangles.
// Close the narrower sub-cell gap and revisit neighbors until consistent.
function resolveSaddles(values: Float64Array, nx: number, ny: number, nz: number, step: number) {
  const stride = [1, nx, nx * ny]
  for (let pass = 0; pass < 8; pass++) {
    let changed = false
    for (let z = 0; z < nz - 1; z++)
      for (let y = 0; y < ny - 1; y++)
        for (let x = 0; x < nx - 1; x++) {
          const a = x + nx * (y + ny * z)
          for (let d = 0; d < 3; d++) {
            const b = a + stride[d],
              c = a + stride[(d + 1) % 3],
              e = b + c - a
            const inside = values[a] < 0
            if (values[b] < 0 === inside || values[c] < 0 === inside || values[e] < 0 !== inside)
              continue
            const p = inside ? b : a,
              q = inside ? c : e
            values[values[p] < values[q] ? p : q] = -step * 0.1
            changed = true
          }
        }
    if (!changed) return
  }
  throw Error('Ambiguous blend topology. Increase resolution or smooth distance')
}

// Surface nets place one vertex per intersected cell and connect four
// neighboring cells for every sign-changing lattice edge.
export function blendGeometry(shape: Blend) {
  const grid = blendGrid(shape)
  const {
    origin: [ox, oy, oz],
    count: [nx, ny, nz],
    step,
  } = grid
  const sample = field(shape)
  const values = new Float64Array(nx * ny * nz)
  for (let k = 0, i = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let l = 0; l < nx; l++) values[i++] = sample(ox + l * step, oy + j * step, oz + k * step)
  return surfaceNets(grid, values, sample)
}

export function surfaceNets(
  grid: ReturnType<typeof fieldGrid>,
  values: Float64Array,
  sample?: (x: number, y: number, z: number) => number,
) {
  const {
    origin: [ox, oy, oz],
    count: [nx, ny, nz],
    step,
  } = grid
  const stride = [1, nx, nx * ny]
  const ids = new Int32Array(values.length).fill(-1)
  resolveSaddles(values, nx, ny, nz, step)
  const positions: number[] = [],
    indices: number[] = [],
    normals: number[] = []
  const offsets = Array.from({ length: 8 }, (_, i) => (i & 1) + ((i >> 1) & 1) * nx + (i >> 2) * nx * ny)
  const diagonal = (a: number, b: number) =>
    (positions[3 * a] - positions[3 * b]) ** 2 +
    (positions[3 * a + 1] - positions[3 * b + 1]) ** 2 +
    (positions[3 * a + 2] - positions[3 * b + 2]) ** 2
  const eps = step * 0.05
  const n = new Vector3()
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let l = 0; l < nx - 1; l++) {
        const i = l + nx * (j + ny * k)
        let mask = 0
        for (let m = 0; m < 8; m++) if (values[i + offsets[m]] < 0) mask |= 1 << m
        if (mask === 0 || mask === 255) continue
        let x = 0,
          y = 0,
          z = 0,
          hits = 0
        for (let d = 0; d < 3; d++) {
          const bit = 1 << d
          for (let m = 0; m < 8; m++) {
            if (m & bit) continue
            const a = values[i + offsets[m]],
              b = values[i + offsets[m] + stride[d]]
            if (a < 0 === b < 0) continue
            // Keep adjacent cells distinct when the level set hits a grid point exactly.
            const t = Math.max(0.001, Math.min(0.999, a / (a - b)))
            x += d === 0 ? t : m & 1
            y += d === 1 ? t : (m >> 1) & 1
            z += d === 2 ? t : m >> 2
            hits++
          }
        }
        x = ox + step * (l + x / hits)
        y = oy + step * (j + y / hits)
        z = oz + step * (k + z / hits)
        if (positions.length >= maxVertices * 3)
          throw Error('Surface exceeds mesh vertex limit. Reduce resolution')
        ids[i] = positions.length / 3
        positions.push(x, y, z)
        if (sample) {
          n.set(
            sample(x + eps, y, z) - sample(x - eps, y, z),
            sample(x, y + eps, z) - sample(x, y - eps, z),
            sample(x, y, z + eps) - sample(x, y, z - eps),
          ).normalize()
          normals.push(n.x, n.y, n.z)
        }
        for (let d = 0; d < 3; d++) {
          if (values[i] < 0 === values[i + stride[d]] < 0) continue
          const u = stride[(d + 1) % 3],
            v = stride[(d + 2) % 3]
          const a = ids[i],
            b = ids[i - u],
            c = ids[i - u - v],
            e = ids[i - v]
          const p = values[i] < 0 ? b : e,
            q = values[i] < 0 ? e : b
          if (diagonal(a, c) <= diagonal(b, e)) indices.push(a, p, c, a, c, q)
          else indices.push(p, c, q, p, q, a)
        }
      }
  if (!sample) return recomputeNormals({ positions, indices }, 180)
  return assetSchema.parse({ positions, indices, normals })
}
