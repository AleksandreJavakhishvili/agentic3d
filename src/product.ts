import { z } from 'zod'
import { meshPacket } from './mesh-packet.js'
import type { Model } from './types.js'

const names = z.array(z.string().min(1)).min(1).max(100000)
export const productSchema = z
  .strictObject({
    review: z.boolean().optional().describe('Also write a standalone HTML viewer for the exported GLB'),
    include: names.optional().describe('Only these evaluated object IDs'),
    exclude: names.optional().describe('Omit these evaluated object IDs, e.g. floor or backdrop'),
    heightMm: z
      .number()
      .positive()
      .optional()
      .describe('Uniformly scale the selection to this world height in mm'),
  })
  .describe(
    'Static product-only GLB without camera, lights or shot metadata. Choose include or exclude.',
  )
export type ProductOptions = z.input<typeof productSchema>

export function productSelection(model: Model, options: ProductOptions) {
  const { include, exclude, heightMm } = productSchema.parse(options)
  if (include && exclude) throw Error('Choose include or exclude')
  const ids = new Set(include ?? exclude)
  for (const name of ids)
    if (!Object.hasOwn(model.objects, name)) throw Error('Unknown product object ' + name)
  const selected = Object.keys(model.objects).filter((name) =>
    include ? ids.has(name) : !ids.has(name),
  )
  if (!selected.length) throw Error('Empty product selection')
  const batch = meshPacket(model, selected, { kernel: 'mesh_extents_v1' })
  if (batch.run() !== 0) throw Error('Invalid product geometry')
  const data = batch.packet
  let low = Infinity,
    high = -Infinity
  for (let i = 0; i < selected.length; i++) {
    low = Math.min(low, data[i * 8 + 2])
    high = Math.max(high, data[i * 8 + 5])
  }
  const sourceHeightMm = high - low
  const scale = heightMm === undefined ? 1 : heightMm / sourceHeightMm
  if (!Number.isFinite(sourceHeightMm) || !Number.isFinite(scale) || scale <= 0)
    throw Error('Invalid product height')
  return {
    selected: new Set(selected),
    report: {
      ...options,
      sourceHeightMm,
      scale,
      instances: selected.length,
      meshes: new Set(selected.map((k) => model.objects[k].mesh)).size,
    },
  }
}
