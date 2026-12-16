import { cutSchema } from './diamond/cuts.js'
import { generatedGeometry } from './generated-geometry.js'
import { z } from 'zod'
import type { Model } from './types.js'

export const ringParameters = z.strictObject({
  innerDiameter: z.number().min(14).max(22).default(16.5),
  bandWidth: z.number().min(2.4).max(2.65).default(2.46),
  ...cutSchema.omit({ cut: true }).shape,
  beadRadius: z.number().min(0.22).max(0.26).default(0.24),
})

export function ring(params: Record<string, number>): Model {
  const { innerDiameter, bandWidth, tableRatio, crownAngle, pavilionAngle, beadRadius } =
    ringParameters.parse(params)
  return generatedGeometry(0, [
    innerDiameter,
    bandWidth,
    tableRatio,
    crownAngle,
    pavilionAngle,
    beadRadius,
  ])
}
