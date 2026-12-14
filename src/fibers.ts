import { compressFibers } from './fiber-contact.js'
import { solidReader } from './solid.js'
import { Box3, Matrix4, Vector3 } from 'three'
import { z } from 'zod'
import { assetPlacement, maxVertices } from './assets.js'
import { id } from './id.js'
import { seededRandom } from './random.js'
import type { Frame, Geometry } from './types.js'

const component = z.number().min(-1).max(1)
const direction = z
  .tuple([component, component, component])
  .refine((v) => Math.hypot(...v) > 1e-9, 'Expected nonzero direction')
export const fiberShape = {
  source: id.describe('Authored mesh or primitive part'),
  name: id.describe('New child part and mesh asset ID'),
  material: id.optional(),
  count: z
    .int()
    .min(1)
    .max(Math.floor(maxVertices / 7)),
  length: z.number().min(0.001).max(1000).describe('Nominal height in mm'),
  radius: z.number().min(0.0001).max(100).describe('Base radius in mm'),
  variation: z.number().min(0).max(0.8).default(0.25),
  spread: z
    .number()
    .min(0)
    .max(1)
    .default(0.2)
    .describe('Random lateral displacement as a fraction of height'),
  comb: direction.optional().describe('Local direction projected onto the surface'),
  bend: z.number().min(0).max(2).default(0.6),
  mask: z
    .strictObject({ axis: direction, minDot: component.default(0) })
    .optional()
    .describe('Filter source triangles by local facing'),
  avoid: z
    .array(id)
    .max(32)
    .optional()
    .describe('Omit strand bounds overlapping these closed authored parts at rest'),
  compressAgainst: id
    .nullable()
    .optional()
    .describe('Compress against this authored box at each sampled pose. Visual response only.'),
  supportPlane: z
    .strictObject({ normal: direction, offsetMm: z.number() })
    .nullable()
    .optional()
    .describe('Compress strands above a plane in source-local mm. Roots must be on the positive side.'),
  seed: z.int().min(0).max(0xffffffff).default(1),
}
const settings = z.strictObject(fiberShape)
export const fiberRecipe = settings.omit({ name: true }).extend({
  dynamics: z
    .strictObject({
      bendHz: z
        .number()
        .positive()
        .max(1000)
        .optional()
        .describe(
          'Elastic resistance to changes in strand curvature, in Hz. Omit for independent node springs.',
        ),
      frequencyHz: z.number().positive().max(1000).describe('Restoring spring frequency in Hz'),
      damping: z.number().nonnegative().max(1000).describe('Relative velocity decay per second'),
      ccd: z
        .boolean()
        .optional()
        .describe(
          'Sweep tapered links between strand substeps for enabled self, group or solid contacts.',
        ),
      relativeMass: z
        .number()
        .min(0.0001)
        .max(10000)
        .optional()
        .describe('Relative mass per mobile node for inter-layer contact. Defaults to 1.'),
      collisionGroup: id
        .optional()
        .describe(
          'Separate strands across dynamic layers with the same group ID. Within-layer contact is independent.',
        ),
      collisionIterations: z
        .int()
        .min(1)
        .max(32)
        .optional()
        .describe(
          'Maximum strand separation passes per substep for self, group or solid contact. Defaults to 4.',
        ),
      solidContacts: z
        .array(id)
        .min(1)
        .max(32)
        .refine((names) => new Set(names).size === names.length, 'Expected distinct solid bodies')
        .optional()
        .describe('Rigid body IDs for tapered strand contact'),
      solidFriction: z
        .number()
        .min(0)
        .max(10)
        .optional()
        .describe(
          'Coulomb coefficient for listed solid contacts, independent of rigid body friction. Defaults to zero.',
        ),
      selfCollision: z.boolean().optional().describe('Separate strands within this layer'),
    })
    .nullable()
    .optional()
    .describe('Simulate strand inertia and gravity at physics substeps'),
})
// Zod applies defaults even inside partial objects. A one-field edit must
// leave the seed, lengths and other previously authored values alone.
export const fiberPatch = fiberRecipe
  .extend({
    seed: fiberShape.seed.removeDefault(),
    variation: fiberShape.variation.removeDefault(),
    spread: fiberShape.spread.removeDefault(),
    bend: fiberShape.bend.removeDefault(),
  })
  .partial()
type Options = z.output<typeof fiberRecipe>

// Each hair is a closed triangular tube with two rings and a tapered tip.
// Rings stay parallel so lateral bending never folds a ring onto its neighbour.
function strand(
  mesh: Geometry,
  root: Vector3,
  n: Vector3,
  comb: Vector3,
  options: Options,
  random: () => number,
) {
  const start = mesh.positions.length / 3
  const h = options.length * (1 + options.variation * (2 * random() - 1))
  const u = new Vector3()
    .crossVectors(n, Math.abs(n.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0))
    .normalize()
  const v = new Vector3().crossVectors(n, u)
  const theta = random() * 2 * Math.PI
  const scatter = options.spread * Math.sqrt(random())
  const lean = comb
    .clone()
    .addScaledVector(n, -comb.dot(n))
    .multiplyScalar(options.bend)
    .addScaledVector(u, Math.cos(theta) * scatter)
    .addScaledVector(v, Math.sin(theta) * scatter)
  const angle = random() * 2 * Math.PI
  function point(t: number, r: number, a: number) {
    const p = root
      .clone()
      .addScaledVector(n, t * h)
      .addScaledVector(lean, t * t * h)
      .addScaledVector(u, r * Math.cos(a))
      .addScaledVector(v, r * Math.sin(a))
    mesh.positions.push(p.x, p.y, p.z)
  }
  for (let ring = 0; ring < 2; ring++) {
    for (let j = 0; j < 3; j++)
      point(ring ? 0.55 : -0.04, options.radius * (ring ? 0.6 : 1), angle + (j * 2 * Math.PI) / 3)
  }
  point(1, 0, 0)
  mesh.indices.push(start, start + 2, start + 1)
  for (let j = 0; j < 3; j++) {
    const a = start + j,
      b = start + ((j + 1) % 3)
    mesh.indices.push(a, b, b + 3, a, b + 3, a + 3, a + 3, b + 3, start + 6)
  }
}

export function growFibers({ scene, model }: Frame, request: z.input<typeof settings>) {
  const options = settings.parse(request)
  const { source, name, material } = options
  const part = scene.parts?.[source]
  if (!part) throw Error('Expected an authored source part ' + source)
  if (scene.assets?.[name] || scene.shapes?.[name] || model.objects[name])
    throw Error('Name already in use ' + name)
  const selected = material ?? part.material
  if (!scene.materials[selected]) throw Error('Missing material ' + selected)
  const { asset, areaMm2, omitted } = fiberGeometry({ scene, model }, options)
  const child = bakeLayer(source, name, selected, asset)
  return {
    changes: { assets: { [name]: asset }, parts: { [name]: child } },
    areaMm2,
    triangles: asset.indices.length / 3,
    ...(options.avoid?.length ? { omitted } : {}),
  }
}

export function bakeLayer(source: string, name: string, selected: string, asset: Geometry) {
  return {
    shape: 'mesh' as const,
    parent: source,
    asset: name,
    material: selected,
    ...assetPlacement(asset.positions),
  }
}

// Return vertices in source-local millimetres. Live child instances inherit
// only the source pose, while standalone baked assets normalize this mesh.
export function fiberGeometry(
  { scene, model }: Frame,
  options: Options,
  readSolid = solidReader(model),
) {
  const { source, avoid = [] } = options
  const { dimensions } = scene.parts![source]
  const object = model.objects[source]
  const mesh = model.meshes[object.mesh]
  if (new Set(avoid).size !== avoid.length) throw Error('Duplicate avoidance part')
  const solids = avoid.map((name) => {
    if (name === source || !scene.parts?.[name])
      throw Error('Expected a different authored solid ' + name)
    return readSolid(name)
  })
  const matrix = new Matrix4().fromArray(object.matrix)
  const pose = new Matrix4().extractRotation(matrix).copyPosition(matrix)
  const bounds = new Box3()
  const vertices = Array.from({ length: 7 }, () => new Vector3())
  const corner = new Vector3()
  function blocked(positions: number[], start: number) {
    bounds.makeEmpty()
    for (const [i, v] of vertices.entries())
      bounds.expandByPoint(v.fromArray(positions, start + 3 * i).applyMatrix4(pose))
    if (!solids.some((overlap) => overlap(bounds))) return false
    // Parallel triangular rings form two tapered sections. Recursively
    // bound slices along the bend to exclude empty corners of the first box.
    function intersects(section: number, lo: number, hi: number, depth: number): boolean {
      bounds.makeEmpty()
      for (let i = 0; i < 3; i++) {
        const a = vertices[section * 3 + i],
          b = vertices[section ? 6 : 3 + i]
        bounds.expandByPoint(corner.lerpVectors(a, b, lo))
        bounds.expandByPoint(corner.lerpVectors(a, b, hi))
      }
      if (!solids.some((overlap) => overlap(bounds))) return false
      if (!depth) return true
      const mid = (lo + hi) / 2
      return intersects(section, lo, mid, depth - 1) || intersects(section, mid, hi, depth - 1)
    }
    return intersects(0, 0, 1, 4) || intersects(1, 0, 1, 4)
  }
  let omitted = 0
  const { count, mask, seed } = options
  const scale = new Vector3(...dimensions)
  const vertex = (i: number) =>
    new Vector3().fromArray(mesh.positions, 3 * mesh.indices[i]).multiply(scale)
  const axis = mask && new Vector3(...mask.axis).normalize()
  // Stratify by actual area after nonuniform part scaling. Rotations and
  // translations are inherited by the resulting child in the scene graph.
  const cumulative = new Float64Array(mesh.indices.length / 3)
  let area = 0
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = vertex(i)
    const cross = vertex(i + 1)
      .sub(a)
      .cross(vertex(i + 2).sub(a))
    const size = cross.length()
    if (!axis || cross.dot(axis) >= mask!.minDot * size) area += size / 2
    cumulative[i / 3] = area
  }
  if (!area) throw Error('No surface matches the fiber mask')
  const random = seededRandom(seed)
  const comb = options.comb ? new Vector3(...options.comb).normalize() : new Vector3()
  const asset: Geometry = { positions: [], indices: [] }
  const plane = options.supportPlane
  const normal = plane && new Vector3(...plane.normal).normalize()
  const point = new Vector3()
  let face = 0
  for (let i = 0; i < count; i++) {
    const distance = area * ((i + random()) / count)
    while (face < cumulative.length - 1 && cumulative[face] <= distance) face++
    const a = vertex(face * 3),
      ab = vertex(face * 3 + 1).sub(a),
      ac = vertex(face * 3 + 2).sub(a)
    const n = ab.clone().cross(ac).normalize()
    const r = Math.sqrt(random()),
      s = random()
    const root = a.addScaledVector(ab, r * (1 - s)).addScaledVector(ac, r * s)
    const start = asset.positions.length
    const indexStart = asset.indices.length
    strand(asset, root, n, comb, options, random)
    if (normal && plane) {
      // Compress only the normal component around the attachment. One
      // positive affine scale per strand keeps triangle winding and taper.
      const clearance = normal.dot(root) - plane.offsetMm
      if (clearance <= 0) throw Error('Fiber root on or behind support plane')
      let reach = 0
      for (let j = start; j < asset.positions.length; j += 3)
        reach = Math.max(reach, point.fromArray(asset.positions, j).sub(root).dot(normal) * -1)
      if (reach > clearance) {
        const scale = clearance / reach
        if (scale < 1e-5) throw Error('Fiber support would collapse a strand')
        for (let j = start; j < asset.positions.length; j += 3) {
          point.fromArray(asset.positions, j)
          const h = normal.dot(point) - normal.dot(root)
          point.addScaledVector(normal, h * (scale - 1)).toArray(asset.positions, j)
        }
      }
    }
    // Draw every sample before rejection to preserve the seeded layout.
    if (solids.length && blocked(asset.positions, start)) {
      asset.positions.length = start
      asset.indices.length = indexStart
      omitted++
    }
  }
  if (!asset.indices.length) throw Error('All fibers overlap avoidance solids')
  if (options.compressAgainst) {
    const target = options.compressAgainst
    if (target === source || scene.parts?.[target]?.shape !== 'box')
      throw Error('Expected a different authored contact box: ' + target)
    if (plane) throw Error('Choose a support plane or a contact box')
    return {
      asset: compressFibers(asset, pose.elements, model.objects[target].matrix),
      areaMm2: area,
      omitted,
    }
  }
  return { asset, areaMm2: area, omitted }
}

// Keep the uncompressed layout fixed across playback, including rest-pose
// avoidance. Never mutate shared meshes or accumulate strain across seeks.
export function fiberMotion(rest: Frame) {
  const layers = Object.entries(rest.scene.fibers ?? {}).flatMap(([name, options]) => {
    const target = options.compressAgainst
    if (!target && !options.dynamics) return []
    const restAsset = options.dynamics
      ? undefined
      : fiberGeometry(rest, { ...options, compressAgainst: null }).asset
    return [{ name, target, restAsset }]
  })
  return (frame: Frame, dynamic?: (name: string) => Geometry) => {
    if (!layers.length) return frame
    const { model } = frame
    model.meshes = { ...model.meshes }
    for (const { name, target, restAsset } of layers) {
      const layer = model.objects[name]
      if (!layer) continue
      const asset = restAsset ?? dynamic?.(name)
      if (!asset) throw Error('Missing fiber simulation for ' + name)
      const box = target && model.objects[target]
      model.meshes[layer.mesh] = box ? compressFibers(asset, layer.matrix, box.matrix) : asset
    }
    return frame
  }
}
