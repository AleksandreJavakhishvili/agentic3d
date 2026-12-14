import { shell, crossingX, edge } from './solid.js'
import { Box3, Triangle, Vector3 } from 'three'
import { z } from 'zod'
import { assetPlacement, assetBounds, maxTriangles } from './assets.js'
import { fieldGrid, smoothUnion, surfaceNets } from './blend.js'
import { id } from './id.js'
import { auditMesh, nextCorner } from './mesh.js'
import type { Frame, Geometry, Scene, Model } from './types.js'

export const fusionShape = {
  parts: z.array(id).min(1).max(16).describe('Ordered static parts to replace by a single mesh'),
  subtract: z
    .strictObject({
      parts: z.array(id).min(1).max(16).describe('Closed solids to cut out and retain as scene parts'),
      clearance: z
        .number()
        .nonnegative()
        .default(0)
        .describe('Expand each cutter in mm before subtraction. Approximate at grid resolution.'),
    })
    .optional(),
  name: id.describe('New part and mesh asset ID'),
  material: id.optional().describe('Required when the parts have different materials'),
  resolution: z.int().min(16).max(160).default(80).describe('Cells across the longest axis'),
  smooth: z.number().nonnegative().default(0).describe('Union blend distance in mm'),
}
const options = z.strictObject(fusionShape)
export const fusionSettings = options.omit({ name: true, material: true })
type Settings = z.output<typeof fusionSettings>
type Grid = ReturnType<typeof fieldGrid>

function crossings(a: Vector3, b: Vector3, c: Vector3, grid: Grid, events: Int32Array) {
  const {
    origin: [ox, oy, oz],
    count: [nx, ny, nz],
    step,
  } = grid
  const area = edge(a, b, c.y, c.z)
  if (!area) return
  if (area < 0) [b, c] = [c, b]
  const y0 = Math.max(0, Math.ceil((Math.min(a.y, b.y, c.y) - oy) / step)),
    y1 = Math.min(ny - 1, Math.floor((Math.max(a.y, b.y, c.y) - oy) / step))
  const z0 = Math.max(0, Math.ceil((Math.min(a.z, b.z, c.z) - oz) / step)),
    z1 = Math.min(nz - 1, Math.floor((Math.max(a.z, b.z, c.z) - oz) / step))
  for (let k = z0; k <= z1; k++)
    for (let j = y0; j <= y1; j++) {
      const y = oy + j * step,
        z = oz + k * step
      const x = crossingX(a, b, c, y, z)
      if (x === undefined) continue
      // Cutters can span the whole grid. Fold crossings to the left into
      // the first sample and keep a sentinel to check winding at the right.
      const at = Math.max(0, Math.min(nx, Math.ceil((x - ox) / step)))
      events[at + (nx + 1) * (j + ny * k)] += Math.sign(area)
    }
}

function accumulate(
  { points, indices }: ReturnType<typeof shell>,
  grid: Grid,
  values: Float64Array,
  smooth: number,
  budget: { left: number },
  clearance?: number,
) {
  const {
    origin: [ox, oy, oz],
    count: [nx, ny, nz],
    step,
  } = grid
  const events = new Int32Array((nx + 1) * ny * nz)
  // Distances beyond the blend band cannot influence the zero surface.
  const band = (clearance ?? smooth) + 2 * step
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
    if (y0 > y1 || z0 > z1) continue
    budget.left -= Math.max(1, x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1)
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
  let removed = 0
  let event = 0
  for (let row = 0; row < values.length; row += nx) {
    let winding = 0
    for (let n = row; n < row + nx; n++) {
      winding += events[event++]
      const d = Math.sqrt(distances[n])
      if (winding && d > 0) interior = true
      const distance = winding ? -d : d
      if (clearance === undefined) values[n] = smoothUnion(values[n], distance, smooth)
      else {
        if (values[n] < 0 && distance <= clearance) removed++
        values[n] = Math.max(values[n], clearance - distance)
      }
    }
    if (winding + events[event++])
      throw Error('Unbalanced mesh crossings. Check geometry or change resolution')
  }
  if (!interior && clearance === undefined) throw Error('Fusion missed a thin part. Increase resolution')
  return removed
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

export function fuseParts({ scene, model }: Frame, request: z.input<typeof options>) {
  const { parts, name, material, resolution, smooth, subtract } = options.parse(request)
  if (scene.physics || scene.game || scene.animation) throw Error('Fusion requires a static scene')
  if (model.objects[name] || scene.assets?.[name] || scene.fusions?.[name])
    throw Error('Choose an unused part and asset name')
  const selected = new Set(parts)
  for (const [key, part] of Object.entries(scene.parts ?? {}))
    if (part.parent && selected.has(part.parent) && !selected.has(key))
      throw Error('Include dependent child ' + key)
  const materials = new Set<string>()
  for (const key of [...parts, ...(subtract?.parts ?? [])]) {
    if (!scene.parts?.[key]) throw Error('Expected authored part ' + key)
    if (selected.has(key)) materials.add(model.objects[key].material)
  }
  if (!material && materials.size > 1) throw Error('Choose one material for the fused mesh')
  const { asset, ...report } = sampleFusion(model, { parts, subtract, smooth, resolution })
  const part = {
    shape: 'mesh' as const,
    asset: name,
    material: material ?? model.objects[parts[0]].material,
    ...assetPlacement(asset.positions),
  }
  const changes = {
    assets: { [name]: asset },
    parts: { ...Object.fromEntries(parts.map((key) => [key, null])), [name]: part },
  }
  return { changes, part, ...report }
}

// Snapshot placements, including any parent transforms. Mesh and procedural
// definitions remain shared with the rest of the project.
export function editableFusion(frame: Frame, request: z.input<typeof options>) {
  const { name, material, ...settings } = options.parse(request)
  const { changes, ...report } = fuseParts(frame, request)
  const inputs: NonNullable<Scene['parts']> = {}
  function include(id: string) {
    if (inputs[id]) return
    const part = frame.scene.parts?.[id]
    if (!part) throw Error('Expected authored fusion input ' + id)
    if (part.shape === 'mesh' && part.asset && frame.scene.fusions?.[part.asset])
      throw Error('Bake nested fusion asset ' + part.asset + ' first')
    inputs[id] = structuredClone(part)
    if (part.parent) include(part.parent)
  }
  for (const key of [...settings.parts, ...(settings.subtract?.parts ?? [])]) include(key)
  const reference = assetBounds(changes.assets[name].positions)
  return {
    ...report,
    changes: { parts: changes.parts, fusions: { [name]: { ...settings, inputs, reference } } },
  }
}

function sampleFusion(model: Model, { parts, subtract, smooth, resolution }: Settings) {
  if (parts.length < 2 && !subtract) throw Error('Fusion needs two parts or a subtraction')
  const selected = new Set(parts)
  if (selected.size !== parts.length) throw Error('Duplicate fusion part')
  const cutters = subtract?.parts ?? []
  if (new Set([...parts, ...cutters]).size !== parts.length + cutters.length)
    throw Error('Duplicate or overlapping cutter IDs')
  const bounds = new Box3()
  let triangles = 0
  const shells = [...parts, ...cutters].map((key) => {
    if (!model.objects[key]) throw Error('Expected authored part ' + key)
    const obj = model.objects[key]
    const source = model.meshes[obj.mesh]
    triangles += source.indices.length / 3
    if (triangles > maxTriangles) throw Error('Too many input triangles for fusion')
    const result = shell(source, obj.matrix, key)
    if (selected.has(key)) for (const p of result.points) bounds.expandByPoint(p)
    return result
  })
  const grid = fieldGrid(bounds.min.toArray(), bounds.max.toArray(), resolution, smooth)
  // Avoid samples exactly on axis-aligned faces.
  grid.origin = grid.origin.map((x, i) => x - grid.step * [0.031, 0.047, 0.061][i])
  const count = grid.count.reduce((a, b) => a * b)
  if (count > 5000000) throw Error('Fusion grid exceeds five million points. Reduce resolution')
  const values = new Float64Array(count).fill(Infinity)
  const budget = { left: 100000000 }
  let removedSamples = 0
  for (const [i, shape] of shells.entries()) {
    const clearance = i < parts.length ? undefined : subtract?.clearance
    removedSamples += accumulate(shape, grid, values, smooth, budget, clearance)
  }
  if (subtract && !removedSamples) throw Error('Cutters missed the selected parts at this resolution')
  if (subtract && !values.some((v) => v < 0))
    throw Error('Subtraction removed the entire mesh at this resolution')
  const asset = surfaceNets(grid, values)
  const components = finishSurface(asset)
  const audit = auditMesh(asset)
  if (audit.normals?.opposingTriangles)
    throw Error('Cannot orient fused surface normals. Change resolution or smoothing')
  if (Object.values(audit.edges).some(Boolean))
    throw Error('Invalid fused topology. Change resolution or smoothing')
  return { asset, components, audit, step: grid.step, ...(subtract ? { removedSamples } : {}) }
}

// Cache only derived recipe meshes. A revision, name or shape ID alone cannot
// distinguish an edited input. Include the evaluated transforms and triangles
// so a shared shape, parent or subdivision edit also invalidates the result.
const cached = new Map<string, { asset: Geometry; bytes: number }>()
const capacity = 32 * 1024 * 1024
let used = 0
export function fusionAsset(model: Model, recipe: Settings) {
  const { parts, subtract, resolution, smooth } = recipe
  const inputs = [...parts, ...(subtract?.parts ?? [])].map((name) => {
    const obj = model.objects[name]
    if (!obj) throw Error('Expected authored part ' + name)
    const { positions, indices } = model.meshes[obj.mesh]
    return { matrix: obj.matrix, positions, indices }
  })
  // Don't serialize large repeated meshes just to look them up.
  const components = inputs.reduce((total, m) => total + m.positions.length + m.indices.length, 0)
  if (components > 400000) return sampleFusion(model, recipe).asset
  const key = JSON.stringify({ parts, subtract, resolution, smooth, inputs })
  const hit = cached.get(key)
  if (hit) {
    cached.delete(key)
    cached.set(key, hit)
    return copyMesh(hit.asset)
  }
  const { asset } = sampleFusion(model, recipe)
  const bytes =
    2 * key.length + 8 * (asset.positions.length + asset.indices.length + (asset.normals?.length ?? 0))
  if (bytes <= capacity) {
    while (used + bytes > capacity || cached.size >= 32) {
      const [old, entry] = cached.entries().next().value!
      cached.delete(old)
      used -= entry.bytes
    }
    cached.set(key, { asset: copyMesh(asset), bytes })
    used += bytes
  }
  return asset
}

function copyMesh({ positions, indices, normals }: Geometry): Geometry {
  return { positions: positions.slice(), indices: indices.slice(), normals: normals?.slice() }
}
