import type { Solver } from '../physics.js'
import { z } from 'zod'
import { id } from '../id.js'
import { jointReadings, type JointReading } from './joints.js'

export const crossingFields = {
  joint: id,
  sampling: z
    .enum(['tick', 'substep', 'solver'])
    .optional()
    .describe(
      'Check tick endpoints by default. Substep checks configured intervals. Solver also checks internal subdivisions. Reports the first match per tick.',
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
export type Crossing = JointThreshold & {
  previous: number
  value: number
  substep?: number
  subdivision?: number
  fromFraction?: number
  fraction?: number
}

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

export function crossesThreshold(
  direction: JointThreshold['direction'],
  previous: number,
  finish: number,
  target: number,
) {
  return direction === 'rising'
    ? previous < target && finish >= target
    : previous > target && finish <= target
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
  if (crossesThreshold(direction, previous, finish, target))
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
  const observeSolver = watches.some((w) => w.sampling === 'solver')
  const detailed = observeSolver || watches.some((w) => w.sampling === 'substep')
  const hits = new Map<number, Crossing>()
  let start: JointReadings, previous: JointReadings, inner: JointReadings
  let fromFraction: number, subdivision: number
  return {
    observeSolver,
    start(solver: Solver, disabled: ReadonlySet<string>) {
      hits.clear()
      fromFraction = subdivision = 0
      inner = previous = start = jointReadings(selected, solver, disabled)
    },
    sample(solver: Solver, disabled: ReadonlySet<string>, substep: number, count: number, part = 1) {
      const boundary = part === 1
      const last = boundary && substep === count
      if (!last && !detailed) return
      const current = jointReadings(selected, solver, disabled)
      const fraction = (substep - 1 + part) / count
      subdivision++
      for (const [index, watch] of watches.entries()) {
        if (hits.has(index)) continue
        const sampling = watch.sampling ?? 'tick'
        if ((sampling === 'tick' && !last) || (sampling === 'substep' && !boundary)) continue
        const before = sampling === 'solver' ? inner : sampling === 'substep' ? previous : start
        const hit = jointCrossing(watch, before, current)
        if (!hit) continue
        if (sampling === 'solver')
          hits.set(index, { ...hit, sampling, substep, subdivision, fromFraction, fraction })
        else hits.set(index, sampling === 'substep' ? { ...hit, sampling, substep } : hit)
      }
      inner = current
      fromFraction = fraction
      if (boundary) {
        previous = current
        subdivision = 0
      }
    },
    hit(index: number) {
      return hits.get(index)
    },
  }
}
