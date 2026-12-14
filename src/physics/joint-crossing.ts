import { z } from 'zod'
import { id } from '../id.js'
import type { JointReading } from './joints.js'

export const crossingFields = {
  joint: id,
  metric: z.enum([
    'gapMm',
    'angleRad',
    'travelMm',
    'speedRadS',
    'speedMmS',
    'axisErrorRad',
    'rotationErrorRad',
  ]),
  direction: z.enum(['rising', 'falling']),
  at: z
    .number()
    .describe(
      'Cross from strictly below or above to the threshold or beyond during one physics tick. Angles use the shortest arc.',
    ),
}
type Threshold = z.output<z.ZodObject<typeof crossingFields>>
export type JointReadings = Record<string, JointReading>
export type Crossing = Threshold & { previous: number; value: number }

export function validateCrossing(
  { joint, metric, at }: Threshold,
  joints?: Record<string, { type: string }>,
) {
  const type = joints?.[joint]?.type
  if (!type) throw Error('Unknown joint ' + joint)
  const supported =
    metric === 'gapMm' ||
    (metric === 'axisErrorRad' && (type === 'hinge' || type === 'slider')) ||
    (metric === 'rotationErrorRad' && (type === 'fixed' || type === 'slider')) ||
    ((metric === 'angleRad' || metric === 'speedRadS') && type === 'hinge') ||
    ((metric === 'travelMm' || metric === 'speedMmS') && type === 'slider')
  if (!supported) throw Error(metric + ' unavailable on ' + type + ' joint ' + joint)
  if (metric === 'angleRad' && Math.abs(at) > Math.PI) throw Error('Hinge threshold outside [-π, π]')
  if ((metric === 'rotationErrorRad' || metric === 'axisErrorRad') && (at < 0 || at > Math.PI))
    throw Error('Joint error threshold outside [0, π]')
  if (metric === 'gapMm' && at < 0) throw Error('Joint gap threshold must be nonnegative')
}

export function jointCrossing(
  { joint, metric, direction, at }: Threshold,
  before: JointReadings,
  after: JointReadings,
): Crossing | undefined {
  const start = before[joint],
    end = after[joint]
  if (!start.active || !end.active) return
  const previous = start[metric]!,
    value = end[metric]!
  let target = at,
    finish = value
  if (metric === 'angleRad') {
    // Lift both the mark and endpoint into the half-turn around the start.
    const turn = 2 * Math.PI
    const lift = (a: number) =>
      a - previous > Math.PI ? a - turn : a - previous < -Math.PI ? a + turn : a
    finish = lift(value)
    target = lift(at)
  }
  if (
    direction === 'rising'
      ? previous < target && finish >= target
      : previous > target && finish <= target
  )
    return { joint, metric, direction, at, previous, value }
}
