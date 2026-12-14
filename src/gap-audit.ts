import { auditFrames, sampleShape } from './audit-frames.js'
import { z } from 'zod'
import { id } from './id.js'
import { gapReader, type surfaceGap } from './surface-gap.js'
import type { Scene } from './types.js'

const rule = z.strictObject({
  first: id,
  second: id,
  min: z.number().nonnegative().optional(),
  max: z.number().nonnegative().optional(),
})
export const gapAuditShape = {
  pairs: z.array(rule).min(1).max(64),
  ...sampleShape,
}
const options = z.strictObject(gapAuditShape)
type Witness = ReturnType<typeof surfaceGap> & { sample: number }
type Summary = {
  limits: z.output<typeof rule>
  failures: number
  closest?: Witness
  farthest?: Witness
  firstFailure?: Witness
}

export async function auditGaps(scene: Scene, args: z.output<typeof options>) {
  const { pairs } = args
  const { frames, axis, samples } = auditFrames(scene, args)
  if (pairs.length * samples.length > 4096) throw Error('Maximum 4096 pair measurements per audit')
  const results: Summary[] = pairs.map((limits) => {
    if (limits.min === undefined && limits.max === undefined)
      throw Error('Specify min or max for each pair')
    if ((limits.min ?? 0) > (limits.max ?? Infinity)) throw Error('Minimum exceeds maximum')
    return { limits, failures: 0 }
  })
  let index = 0
  for await (const { model } of frames) {
    const read = gapReader(model)
    const sample = samples[index++]
    for (const result of results) {
      const { first, second, min = 0, max = Infinity } = result.limits
      for (const name of [first, second])
        if (!Object.hasOwn(model.objects, name))
          throw Error('Unknown or hidden object ' + name + ' at ' + axis + ' ' + sample)
      const point = { sample, ...read(first, second) }
      if (!result.closest || point.distance < result.closest.distance) result.closest = point
      if (!result.farthest || point.distance > result.farthest.distance) result.farthest = point
      if (point.distance < min || point.distance > max) {
        result.failures++
        result.firstFailure ??= point
      }
    }
  }
  return { units: 'mm', axis, samples, passed: results.every((r) => !r.failures), results }
}
