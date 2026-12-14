import { Box3, Matrix4, Triangle, Vector3 } from 'three'
import { z } from 'zod'
import { assetBounds, maxTriangles, maxVertices } from './assets.js'
import { fieldGrid, smoothUnion, surfaceNets } from './blend.js'
import { id } from './id.js'
import { auditMesh, nextCorner } from './mesh.js'
import type { Frame, Geometry } from './types.js'

export const fusionShape = {
  parts: z.array(id).min(2).max(16).describe('Ordered static parts to replace by a single mesh'),
  name: id.describe('New part and mesh asset ID'),
  material: id.optional().describe('Required when the parts have different materials'),
  resolution: z.int().min(16).max(160).default(80).describe('Cells across the longest axis'),
  smooth: z.number().nonnegative().default(0).describe('Union blend distance in mm'),
}
const options = z.strictObject(fusionShape)
type Grid = ReturnType<typeof fieldGrid>

// Rejoin split shading/UV seams, including the roundoff at primitive poles.
function shell(source: Geometry, matrix: number[], name: string) {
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
  if (lookup.size > maxVertices) throw Error('Too many vertices for fusion')
  const audit = auditMesh({ positions, indices })
  if (audit.degenerate || Object.values(audit.edges).some(Boolean))
    throw Error('Fusion requires closed consistently wound meshes: ' + name)
  const transform = new Matrix4().fromArray(matrix)
  const points: Vector3[] = []
  for (let i = 0; i < positions.length; i += 3)
    points.push(new Vector3().fromArray(positions, i).applyMatrix4(transform))
  return { points, indices }
}

// Rasterize triangles onto YZ. A half-open edge rule counts shared
// edges just once. Compute each edge in a canonical order for exact ties.
function edge(a: Vector3, b: Vector3, y: number, z: number): number {
  if (a.y > b.y || (a.y === b.y && a.z > b.z)) return -edge(b, a, y, z)
  return (b.y - a.y) * (z - a.z) - (b.z - a.z) * (y - a.y)
}
function accepts(a: Vector3, b: Vector3, v: number) {
  return v > 0 || (v === 0 && (a.y < b.y || (a.y === b.y && a.z < b.z)))
}
function crossings(a: Vector3, b: Vector3, c: Vector3, grid: Grid, events: Int32Array) {
  const {
    origin: [ox, oy, oz],
    count: [nx, ny],
    step,
  } = grid
  const area = edge(a, b, c.y, c.z)
  if (!area) return
  if (area < 0) [b, c] = [c, b]
  const y0 = Math.ceil((Math.min(a.y, b.y, c.y) - oy) / step),
    y1 = Math.floor((Math.max(a.y, b.y, c.y) - oy) / step)
  const z0 = Math.ceil((Math.min(a.z, b.z, c.z) - oz) / step),
    z1 = Math.floor((Math.max(a.z, b.z, c.z) - oz) / step)
  for (let k = z0; k <= z1; k++)
    for (let j = y0; j <= y1; j++) {
      const y = oy + j * step,
        z = oz + k * step
      const u = edge(b, c, y, z),
        v = edge(c, a, y, z),
        w = edge(a, b, y, z)
      if (!accepts(b, c, u) || !accepts(c, a, v) || !accepts(a, b, w)) continue
      const x = (a.x * u + b.x * v + c.x * w) / (u + v + w)
      events[Math.ceil((x - ox) / step) + nx * (j + ny * k)] += Math.sign(area)
    }
}

function accumulate(
  { points, indices }: ReturnType<typeof shell>,
  grid: Grid,
  values: Float64Array,
  smooth: number,
  budget: { left: number },
) {
  const {
    origin: [ox, oy, oz],
    count: [nx, ny, nz],
    step,
  } = grid
  const events = new Int32Array(values.length)
  // Distances beyond the blend band cannot influence the zero surface.
  const band = smooth + 2 * step
  const distances = new Float64Array(values.length).fill(band * band)
  const box = new Box3(),
    triangle = new Triangle(),
    p = new Vector3(),
    q = new Vector3()
  for (let i = 0; i < indices.length; i += 3) {
    const a = points[indices[i]],
      b = points[indices[i + 1]],
      c = points[indices[i + 2]]
    triangle.set(a, b, c)
    box.setFromPoints([a, b, c]).expandByScalar(band)
    const x0 = Math.max(0, Math.ceil((box.min.x - ox) / step)),
      x1 = Math.min(nx - 1, Math.floor((box.max.x - ox) / step))
    const y0 = Math.max(0, Math.ceil((box.min.y - oy) / step)),
      y1 = Math.min(ny - 1, Math.floor((box.max.y - oy) / step))
    const z0 = Math.max(0, Math.ceil((box.min.z - oz) / step)),
      z1 = Math.min(nz - 1, Math.floor((box.max.z - oz) / step))
    budget.left -= (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1)
    if (budget.left < 0)
      throw Error('Fusion work limit exceeded. Reduce resolution, smooth or triangle count')
    crossings(a, b, c, grid, events)
    for (let k = z0; k <= z1; k++)
      for (let j = y0; j <= y1; j++)
        for (let l = x0; l <= x1; l++) {
          const n = l + nx * (j + ny * k)
          p.set(ox + l * step, oy + j * step, oz + k * step)
          triangle.closestPointToPoint(p, q)
          distances[n] = Math.min(distances[n], p.distanceToSquared(q))
        }
  }
  let interior = false
  for (let row = 0; row < values.length; row += nx) {
    let winding = 0
    for (let n = row; n < row + nx; n++) {
      winding += events[n]
      const d = Math.sqrt(distances[n])
      if (winding && d > 0) interior = true
      values[n] = smoothUnion(values[n], winding ? -d : d, smooth)
    }
    if (winding) throw Error('Unbalanced mesh crossings. Check geometry or change resolution')
  }
  if (!interior) throw Error('Fusion missed a thin part. Increase resolution')
}

// Average normals over one ring without moving the silhouette. Avoid
// smoothing across abrupt changes such as the two sides of a thin sheet.
function finishSurface(mesh: Geometry) {
  const { indices, normals } = mesh
  const roots = Int32Array.from({ length: mesh.positions.length / 3 }, (_, i) => i)
  function root(i: number) {
    while (roots[i] !== i) {
      roots[i] = roots[roots[i]]
      i = roots[i]
    }
    return i
  }
  const sums = new Float64Array(mesh.positions.length)
  const a = new Vector3(),
    b = new Vector3()
  for (let i = 0; i < indices.length; i++) {
    const u = indices[i],
      v = indices[nextCorner(i)]
    roots[root(u)] = root(v)
    a.fromArray(normals!, 3 * u)
    b.fromArray(normals!, 3 * v)
    if (a.dot(b) > 0.8) a.lerp(b, 0.75)
    a.add(b.fromArray(sums, 3 * u)).toArray(sums, 3 * u)
  }
  let components = 0
  for (let i = 0; i < roots.length; i++) {
    if (roots[i] === i) components++
    a.fromArray(sums, 3 * i)
      .normalize()
      .toArray(normals!, 3 * i)
  }
  // Project each normal into the outward half-spaces of all incident
  // faces. Splitting vertices here would reopen the indexed surface.
  const face = new Vector3()
  for (let pass = 0; pass < 24; pass++) {
    let corrected = false
    for (let i = 0; i < indices.length; i += 3) {
      a.fromArray(mesh.positions, 3 * indices[i])
      b.fromArray(mesh.positions, 3 * indices[i + 1]).sub(a)
      face
        .fromArray(mesh.positions, 3 * indices[i + 2])
        .sub(a)
        .cross(b)
        .normalize()
        .negate()
      for (let j = i; j < i + 3; j++) {
        const k = indices[j] * 3
        a.fromArray(normals!, k)
        const dot = a.dot(face)
        if (dot >= 0) continue
        a.addScaledVector(face, 0.001 - dot)
          .normalize()
          .toArray(normals!, k)
        corrected = true
      }
    }
    if (!corrected) break
  }
  return components
}

export function fuseParts(
  { scene, model }: Frame,
  { parts, name, material, resolution, smooth }: z.output<typeof options>,
) {
  if (scene.physics || scene.game || scene.animation) throw Error('Fusion requires a static scene')
  if (model.objects[name] || scene.assets?.[name]) throw Error('Choose an unused part and asset name')
  const selected = new Set(parts)
  if (selected.size !== parts.length) throw Error('Duplicate fusion part')
  for (const [key, part] of Object.entries(scene.parts ?? {}))
    if (part.parent && selected.has(part.parent) && !selected.has(key))
      throw Error('Include dependent child ' + key)
  const bounds = new Box3()
  const materials = new Set<string>()
  let triangles = 0
  const shells = parts.map((key) => {
    if (!scene.parts?.[key]) throw Error('Expected authored part ' + key)
    const obj = model.objects[key]
    materials.add(obj.material)
    const source = model.meshes[obj.mesh]
    triangles += source.indices.length / 3
    if (triangles > maxTriangles) throw Error('Too many input triangles for fusion')
    const result = shell(source, obj.matrix, key)
    for (const p of result.points) bounds.expandByPoint(p)
    return result
  })
  if (!material && materials.size > 1) throw Error('Choose one material for the fused mesh')
  const grid = fieldGrid(bounds.min.toArray(), bounds.max.toArray(), resolution, smooth)
  // Avoid samples exactly on axis-aligned faces.
  grid.origin = grid.origin.map((x, i) => x - grid.step * [0.031, 0.047, 0.061][i])
  const count = grid.count.reduce((a, b) => a * b)
  if (count > 5000000) throw Error('Fusion grid exceeds five million points. Reduce resolution')
  const values = new Float64Array(count).fill(Infinity)
  const budget = { left: 100000000 }
  for (const shape of shells) accumulate(shape, grid, values, smooth, budget)
  const asset = surfaceNets(grid, values)
  const components = finishSurface(asset)
  const audit = auditMesh(asset)
  if (audit.normals?.opposingTriangles)
    throw Error('Cannot orient fused surface normals. Change resolution or smoothing')
  if (Object.values(audit.edges).some(Boolean))
    throw Error('Invalid fused topology. Change resolution or smoothing')
  const { min, extent } = assetBounds(asset.positions)
  const part = {
    shape: 'mesh' as const,
    asset: name,
    material: material ?? model.objects[parts[0]].material,
    dimensions: new Vector3(...extent).toArray(),
    position: new Vector3(...min.map((v, i) => v + extent[i] / 2)).toArray(),
  }
  const changes = {
    assets: { [name]: asset },
    parts: { ...Object.fromEntries(parts.map((key) => [key, null])), [name]: part },
  }
  return { changes, components, audit, step: grid.step, part }
}
