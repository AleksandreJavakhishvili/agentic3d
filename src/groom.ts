import { z } from 'zod'
import { assetBounds, maxVertices, referenceBounds } from './assets.js'
import { fixedBatch } from './physics/rigid-runtime.js'
import { id } from './id.js'
import type { Scene, Geometry } from './types.js'

const coordinate = z.number().min(-10000).max(10000)
const point = z.tuple([coordinate, coordinate, coordinate])
const options = {
  guides: z
    .array(z.array(point).min(2).max(64))
    .min(1)
    .max(256)
    .describe('Equal-length lists of XYZ controls, from root to tip, in parent-local mm'),
  count: z.int().min(1).max(25000).describe('Strands per guide'),
  steps: z.int().min(1).max(32).default(4).describe('Intervals per guide span'),
  radius: z.number().min(0.0001).max(100).describe('Maximum root radius in mm'),
  width: z.number().min(0).max(1000).describe('Bundle radius at roots in mm'),
  clump: z.number().min(0).max(1).default(0.65).describe('Fraction of bundle radius lost by the tip'),
  wave: z.number().min(0).max(1000).default(0).describe('Wave radius in mm'),
  turns: z.number().min(0).max(64).default(1).describe('Wave turns from root to tip'),
  seed: z.int().min(0).max(0xffffffff).default(1),
}
const settings = z.strictObject(options)
// Patch values must never reapply defaults to unrelated groom properties.
export const groomEdits = z
  .record(
    id,
    settings
      .extend({
        steps: options.steps.removeDefault(),
        clump: options.clump.removeDefault(),
        wave: options.wave.removeDefault(),
        turns: options.turns.removeDefault(),
        seed: options.seed.removeDefault(),
      })
      .partial(),
  )
  .describe(
    'Change only selected guide bundle settings by shape ID, retaining placement and other controls.',
  )
export const groomShape = settings.extend({
  kind: z.literal('groom'),
  reference: referenceBounds.optional(),
})
export const groomRequest = { name: id, material: id, parent: id.optional(), ...options }
type Settings = z.output<typeof settings>
export function groomSize(s: Settings) {
  const controls = s.guides[0].length
  if (s.guides.some((g) => g.length !== controls)) throw Error('Groom guides need equal control counts')
  const rings = (controls - 1) * s.steps
  if (s.wave > 0 && s.turns * 4 > rings) throw Error('Use at least four intervals per wave turn')
  const strands = s.count * s.guides.length
  const vertices = strands * (3 * rings + 1)
  if (vertices > maxVertices)
    throw Error('Groom exceeds ' + maxVertices + ' vertices. Reduce count or steps.')
  return { controls, strands, vertices, triangles: strands * (6 * rings - 2) }
}

export function groomGeometry(input: z.input<typeof settings>, module?: WebAssembly.Module): Geometry {
  const s = settings.parse(input)
  const { controls, vertices, triangles } = groomSize(s)
  const start = 10 + 3 * controls * s.guides.length
  const end = start + 3 * vertices
  const batch = fixedBatch('groom_v1', end + 3 * triangles, module)
  batch.packet.set([
    s.guides.length,
    controls,
    s.steps,
    s.count,
    s.radius,
    s.width,
    s.clump,
    s.wave,
    s.turns,
    s.seed,
  ])
  let at = 10
  for (const guide of s.guides)
    for (const xyz of guide) {
      batch.packet.set(xyz, at)
      at += 3
    }
  if (batch.run() !== vertices)
    throw Error('Invalid groom path. Check coincident points, reversals and collapsed strands.')
  const p = batch.packet
  return { positions: Array.from(p.subarray(start, end)), indices: Array.from(p.subarray(end)) }
}

export function groomMesh({ kind, reference, ...settings }: z.output<typeof groomShape>) {
  return { ...groomGeometry(settings), reference }
}
export function groom(scene: Scene, input: z.input<typeof request>) {
  const { name, material, parent, ...s } = request.parse(input)
  if (!scene.materials[material]) throw Error('Missing material ' + material)
  if (parent && !scene.parts?.[parent]) throw Error('Unknown groom parent ' + parent)
  if (scene.parts?.[name] || scene.shapes?.[name] || scene.assets?.[name] || scene.fusions?.[name])
    throw Error('Name already in use ' + name)
  const { strands, triangles } = groomSize(s)
  const reference = assetBounds(groomGeometry(s).positions)
  // Keep the original normalization after edits, including very thin bundles.
  for (let i = 0; i < 3; i++) reference.extent[i] = Math.max(0.001, reference.extent[i])
  const shape = { kind: 'groom' as const, ...s, reference }
  const part = {
    shape: 'procedural' as const,
    asset: name,
    material,
    ...(parent ? { parent } : {}),
    position: reference.min.map((v, i) => v + reference.extent[i] / 2) as [number, number, number],
    dimensions: reference.extent,
  }
  return { name, strands, triangles, changes: { parts: { [name]: part }, shapes: { [name]: shape } } }
}
const request = z.strictObject(groomRequest)
