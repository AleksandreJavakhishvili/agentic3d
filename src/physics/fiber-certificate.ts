import { z } from 'zod'
import { id } from '../id.js'
import { vectorSchema as vec } from './balance-certificate.js'
import { literals } from './lean-values.js'

export const fiberSelection = z.strictObject({ entity: id, body: id, link: z.int().nonnegative() })
const pose = z.strictObject({ joint: vec, end: vec, center: vec })
const unit = z.number().min(0).max(1)
export const fiberData = fiberSelection.extend({
  tick: z.int().positive(),
  substep: z.int().positive(),
  substeps: z.int().positive(),
  radius: z.number().positive(),
  jointRadius: z.number().positive(),
  endRadius: z.number().nonnegative(),
  before: pose,
  after: pose,
  entry: z.strictObject({ lower: unit, upper: unit, t: unit }).optional(),
})
export type FiberData = z.output<typeof fiberData>
export type FiberProbe = z.output<typeof fiberSelection> & {
  tick: number
  substep: number
  record: (sample: FiberData) => void
}

export function fiberStatement(data: FiberData) {
  const { before, after, entry } = data
  const scalars = [
    data.radius,
    data.jointRadius,
    data.endRadius,
    entry?.lower ?? 1,
    entry?.upper ?? 1,
    entry?.t ?? 0,
  ]
  const vectors = [before.joint, before.end, before.center, after.joint, after.end, after.center]
  const { scale, vector, literal } = literals([...scalars, ...vectors.flat()])
  const args = [!!entry, scale, ...scalars.map(literal), ...vectors.map(vector)]
  return `def fiberResult := Fiber.verify ${args.join(' ')}
theorem coverage0 : fiberResult ≠ none := by decide +kernel
theorem fiber0 : fiberResult = some true := by decide +kernel`
}
