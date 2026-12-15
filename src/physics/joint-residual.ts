import { solverTime } from './solver-time.js'
import { z } from 'zod'
import { id } from '../id.js'

export const jointResidualStop = z.strictObject({
  kind: z.literal('jointResidual'),
  joint: id.optional(),
  metric: z.enum(['linearMmS', 'angularRadS']),
  atLeast: z
    .number()
    .positive()
    .describe(
      'Stop after the first tick with this much unwanted speed on locked axes or beyond joint travel limits.',
    ),
})
export type JointResidualStop = z.infer<typeof jointResidualStop>
type Sample = ReturnType<typeof solverTime> & { subdivision: number; joint: string; value: number }
export type JointResidualHit = JointResidualStop & Sample

export function monitorJointResiduals(dt: number, count: number, stop?: JointResidualStop) {
  let checked = 0
  let first: JointResidualHit | null = null
  const peaks: Partial<Record<JointResidualStop['metric'], Sample>> = {}
  return {
    record(
      index: number,
      subdivision: number,
      within: number,
      joint: string,
      linearMmS: number,
      angularRadS: number,
    ) {
      if (stop?.joint !== undefined && stop.joint !== joint) return
      checked++
      function check(metric: JointResidualStop['metric'], value: number) {
        if (!Number.isFinite(value)) throw Error('Nonfinite joint residual at ' + joint)
        const peak = peaks[metric]
        if (peak && value <= peak.value) return
        const sample = { ...solverTime(index, count, dt / count, within), subdivision, joint, value }
        peaks[metric] = sample
        if (!first && stop?.metric === metric && value >= stop.atLeast) first = { ...stop, ...sample }
      }
      check('linearMmS', linearMmS)
      check('angularRadS', angularRadS)
    },
    hit: () => first,
    summary: () => ({ checked, ...peaks }),
  }
}
export type JointResidualSink = ReturnType<typeof monitorJointResiduals>['record']
