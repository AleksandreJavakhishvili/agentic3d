import { z } from 'zod'
import { fractions } from '../portable/optics.js'
import { opticalEngine, opticsSchema } from './analysis.js'
import { cutGeometry, cutSchema } from './cuts.js'

const { cut, tableRatio, crownAngle, pavilionAngle } = cutSchema.shape
export const searchShape = {
  optics: opticsSchema,
  cuts: z.array(cut.unwrap()).min(1).max(6).default(['round']),
  tables: z.array(tableRatio.unwrap()).min(1).max(32).default([0.53, 0.55, 0.57, 0.59, 0.61]),
  crowns: z.array(crownAngle.unwrap()).min(1).max(32).default([30, 32, 34.5, 36, 38]),
  pavilions: z.array(pavilionAngle.unwrap()).min(1).max(32).default([39, 40, 40.75, 41, 42]),
  size: z.int().min(16).max(128).default(32),
  limit: z.int().min(1).max(24).default(6),
}
export function screenCuts(options: z.output<z.ZodObject<typeof searchShape>>, ior: number) {
  const { cuts, tables, crowns, pavilions, size, limit } = options
  const count = cuts.length * tables.length * crowns.length * pavilions.length
  if (count > 4096 || count * size * size > 4200000)
    throw Error('Reduce grid or map size to at most 4096 designs and 4.2 million rays')
  const designs = []
  for (const cut of new Set(cuts))
    for (const tableRatio of new Set(tables))
      for (const crownAngle of new Set(crowns))
        for (const pavilionAngle of new Set(pavilions)) {
          designs.push({ cut, tableRatio, crownAngle, pavilionAngle })
        }
  const { engine, batch } = opticalEngine(options.optics)
  const results = []
  for (let i = 0; i < designs.length; i += 64) {
    const group = designs.slice(i, i + 64)
    const maps = batch(group.map(cutGeometry), { size, ior })
    for (const [index, pixels] of maps.entries())
      results.push({ design: group[index], ...fractions(pixels) })
  }
  results.sort((a, b) => b.returnFraction - a.returnFraction || a.trappedFraction - b.trappedFraction)
  const best = results.slice(0, limit)
  return { optics: engine, tested: results.length, size, ior, best, cuts: best.map((row) => row.design) }
}
