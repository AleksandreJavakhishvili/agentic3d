import type { Solver } from '../physics.js'
import { z } from 'zod'
import { id } from '../id.js'
import { jointReadings, type JointReading } from './joints.js'

export const crossingFields = {
  joint: id,
  sampling: z
    .enum(['tick', 'substep'])
    .optional()
    .describe(
      'Check tick endpoints by default. Substep checks each configured physics interval and reports the first match per tick.',
    ),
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
// One watch for each game rule plus a debugger stop.
const watchesSchema = z.array(z.object(crossingFields)).max(257)
export type JointThreshold = z.output<typeof watchesSchema>[number]
export type JointReadings = Record<string, JointReading>
export type Crossing = JointThreshold & { previous: number; value: number; substep?: number }

export function validateCrossing(
  { joint, metric, at }: JointThreshold,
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
  { joint, metric, direction, at }: JointThreshold,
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

// Gather each watched pose once per boundary, before any game rule can change the world.
// Keep only the first crossing per watch. A reversal can satisfy two different watches.
export function jointMonitor(
  specs: readonly JointThreshold[],
  joints: Parameters<typeof jointReadings>[0],
) {
  const watches = watchesSchema.parse(specs)
  const configs = Object.fromEntries(joints.map((j) => [j.name, j.config]))
  for (const watch of watches) validateCrossing(watch, configs)
  const names = new Set(watches.map((w) => w.joint))
  const selected = joints.filter((j) => names.has(j.name))
  const detailed = watches.some((w) => w.sampling === 'substep')
  const hits = new Map<number, Crossing>()
  let start: JointReadings, previous: JointReadings
  return {
    start(solver: Solver, disabled: ReadonlySet<string>) {
      hits.clear()
      previous = start = jointReadings(selected, solver, disabled)
    },
    sample(solver: Solver, disabled: ReadonlySet<string>, substep: number, last: boolean) {
      if (!last && !detailed) return
      const current = jointReadings(selected, solver, disabled)
      for (const [index, watch] of watches.entries()) {
        const fine = watch.sampling === 'substep'
        if ((!fine && !last) || hits.has(index)) continue
        const hit = jointCrossing(watch, fine ? previous : start, current)
        if (hit) hits.set(index, fine ? { ...hit, sampling: 'substep', substep } : hit)
      }
      previous = current
    },
    hit(index: number) {
      return hits.get(index)
    },
  }
}
