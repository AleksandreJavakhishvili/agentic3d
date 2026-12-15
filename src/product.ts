import { z } from 'zod'
import { meshPacket, reduceGrid } from './mesh-packet.js'
import type { Model, Geometry } from './types.js'

const names = z.array(z.string().min(1)).min(1).max(100000)
export const productSchema = z
  .strictObject({
    maxDeviationMm: z
      .number()
      .positive()
      .optional()
      .describe(
        'Allow closed grids and open tubes to be simplified within this output-space displacement in mm. Preserves top and bottom meshes.',
      ),
    turntableSeconds: z
      .number()
      .min(0.1)
      .max(3600)
      .optional()
      .describe('Loop one revolution around the selected bounds center in this many seconds'),
    review: z.boolean().optional().describe('Also write a standalone HTML viewer for the exported GLB'),
    include: names.optional().describe('Only these evaluated object IDs'),
    exclude: names.optional().describe('Omit these evaluated object IDs, e.g. floor or backdrop'),
    heightMm: z
      .number()
      .positive()
      .optional()
      .describe('Uniformly scale the selection to this world height in mm'),
  })
  .describe('Product-only GLB without camera, lights or shot metadata. Choose include or exclude.')
export type ProductOptions = z.input<typeof productSchema>

export function productNames(model: Model, { include, exclude }: ProductOptions) {
  if (include && exclude) throw Error('Choose include or exclude')
  const ids = new Set(include ?? exclude)
  for (const name of ids)
    if (!Object.hasOwn(model.objects, name)) throw Error('Unknown product object ' + name)
  const selected = Object.keys(model.objects).filter((name) =>
    include ? ids.has(name) : !ids.has(name),
  )
  if (!selected.length) throw Error('Empty product selection')
  return selected
}

export function productSelection(model: Model, options: ProductOptions, module?: WebAssembly.Module) {
  const parsed = productSchema.parse(options)
  const { heightMm, maxDeviationMm } = parsed
  const selected = productNames(model, parsed)
  const batch = meshPacket(model, selected, { kernel: 'mesh_extents_v1', module })
  if (batch.run() !== 0) throw Error('Invalid product geometry')
  const data = batch.packet
  let left = Infinity,
    right = -Infinity,
    front = Infinity,
    back = -Infinity
  let low = Infinity,
    high = -Infinity
  for (let i = 0; i < selected.length; i++) {
    left = Math.min(left, data[i * 8])
    right = Math.max(right, data[i * 8 + 3])
    front = Math.min(front, data[i * 8 + 1])
    back = Math.max(back, data[i * 8 + 4])
    low = Math.min(low, data[i * 8 + 2])
    high = Math.max(high, data[i * 8 + 5])
  }
  const sourceHeightMm = high - low
  const scale = heightMm === undefined ? 1 : heightMm / sourceHeightMm
  if (!Number.isFinite(sourceHeightMm) || !Number.isFinite(scale) || scale <= 0)
    throw Error('Invalid product height')
  const reduced = new Map<string, Geometry>()
  const stats = { sourceTriangles: 0, triangles: 0, reducedMeshes: 0, worstDeviationMm: 0 }
  if (maxDeviationMm !== undefined) {
    // Gather all instances before reusing the shared WASM packet.
    const groups = new Map<string, string[]>()
    const locked = new Set<string>()
    for (const [i, name] of selected.entries()) {
      const key = model.objects[name].mesh
      const group = groups.get(key) ?? []
      group.push(name)
      groups.set(key, group)
      if (data[i * 8 + 2] <= low + 1e-9 || data[i * 8 + 5] >= high - 1e-9) locked.add(key)
    }
    for (const [key, names] of groups) {
      const mesh = model.meshes[key]
      stats.sourceTriangles += (mesh.indices.length / 3) * names.length
      const choice = !locked.has(key) && reduceGrid(model, names, maxDeviationMm, scale, module)
      if (choice) {
        reduced.set(key, choice.geometry)
        stats.worstDeviationMm = Math.max(stats.worstDeviationMm, choice.error)
      }
      stats.triangles += ((reduced.get(key) ?? mesh).indices.length / 3) * names.length
    }
    stats.reducedMeshes = reduced.size
  }
  return {
    centerMm: [(left + right) / 2, (front + back) / 2],
    reduced,
    selected: new Set(selected),
    report: {
      ...options,
      ...(maxDeviationMm !== undefined && { detail: stats }),
      sourceHeightMm,
      scale,
      instances: selected.length,
      meshes: new Set(selected.map((k) => model.objects[k].mesh)).size,
    },
  }
}
