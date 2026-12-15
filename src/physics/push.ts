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

export const forceFields = {
  target: id,
  newtons: xyz.describe('Force in N. Direction defaults to world coordinates'),
  space: z.enum(['world', 'local']).optional(),
  at: applicationPoint.optional(),
}
export const forceDuration = z.strictObject({ ...forceFields, ticks: z.int().min(1).max(12000) })
export type LoadCommand =
  | ({ type: 'force' } & z.output<typeof forceDuration>)
  | ({ type: 'impulse' } & Omit<z.output<typeof schedule>[number], 'step'>)

export const forceSchedule = z
  .array(
    z
      .strictObject({
        ...forceFields,
        start: z.int().positive().describe('First active tick, starting at 1'),
        end: z.int().positive().describe('Last active tick, inclusive'),
      })
      .refine((f) => f.end >= f.start, 'Force end precedes start'),
  )
  .max(4096)

export const mediumSchema = z.strictObject({
  densityKgM3: z.number().positive().max(1e5),
  flowMmS: xyz.describe('Uniform medium velocity in world axes'),
  dragAreaMm2: z
    .record(id, z.number().positive().max(1e12))
    .describe('Effective drag coefficient times frontal area for each dynamic body'),
})
