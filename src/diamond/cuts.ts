import { z } from 'zod'
import { generatedGeometry } from '../generated-geometry.js'
import type { Geometry } from '../types.js'

export const cutSchema = z.strictObject({
  cut: z.enum(['round', 'oval', 'pear', 'cushion', 'princess', 'emerald']).default('round'),
  tableRatio: z.number().min(0.53).max(0.61).default(0.57),
  crownAngle: z.number().min(28).max(40).default(34.5),
  pavilionAngle: z.number().min(38).max(44).default(40.75),
})

export function cutGeometry(input: z.input<typeof cutSchema>): Geometry {
  const { cut, tableRatio, crownAngle, pavilionAngle } = cutSchema.parse(input)
  const mode = 2 + cutSchema.shape.cut.unwrap().options.indexOf(cut)
  return generatedGeometry(mode, [tableRatio, crownAngle, pavilionAngle]).meshes.form
}
