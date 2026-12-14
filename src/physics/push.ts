import { z } from 'zod'
import { id } from '../id.js'

const scalar = z.number().min(-1e6).max(1e6)
const xyz = z.tuple([scalar, scalar, scalar])
export const applicationPoint = z.union([
  z.strictObject({ world: xyz.describe('World point in mm') }),
  z.strictObject({ local: xyz.describe('Body-local offset in mm from center of mass') }),
])
export type ApplicationPoint = z.output<typeof applicationPoint>
export const impulseFields = {
  target: id,
  vector: xyz.describe('World impulse in kg mm/s'),
  at: applicationPoint.optional(),
}
export const schedule = z
  .array(
    z.strictObject({
      step: z.int().positive().describe('Apply before this integration step, starting at 1'),
      ...impulseFields,
    }),
  )
  .max(4096)
