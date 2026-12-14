import { z } from 'zod'
import { recording } from './inputs.js'
import { totalTicks } from '../recording.js'

export const visibilityShape = {
  replay: recording,
  start: z.int().nonnegative().default(0),
  end: z.int().nonnegative().optional().describe('Inclusive tick. Defaults to the end of the inputs.'),
  stride: z
    .int()
    .positive()
    .default(12)
    .describe(
      'Use 1 to check every simulated tick. Always samples both endpoints unless play has finished.',
    ),
  minFraction: z.number().min(0).max(1).default(0.75),
  minPixels: z.int().positive().default(1),
  allowClipped: z.boolean().default(false),
  allowHidden: z
    .boolean()
    .default(false)
    .describe('Exempt objects removed by game rules, such as collected pickups.'),
}
export type Criteria = z.output<z.ZodObject<typeof visibilityShape>>
type Observation = ReturnType<Window['inspectSandbox']>['observations'][string]
export type Sample = {
  camera?: import('../types.js').Scene['camera']
  tick: number
  score: number
  status: string
  objects: Record<string, Observation>
  failures: Record<string, string[]>
}

export function auditTicks(options: Criteria, width: number, height: number, watched: number) {
  const limit = totalTicks(options.replay.inputs)
  const { start, end = limit, stride } = options
  if (start > end || end > limit) throw Error('Expected ordered replay ticks from 0 to ' + limit)
  const count = Math.ceil((end - start) / stride) + 1
  if (count > 3600 || count * (watched + 1) * width * height > 500_000_000)
    throw Error(
      'Camera audit too large. Reduce resolution, watched objects or tick range, or increase stride.',
    )
  return Array.from({ length: count }, (_, i) => (i === count - 1 ? end : start + i * stride))
}

function violations(o: Observation, criteria: Criteria) {
  if (o.state === 'hidden') return criteria.allowHidden ? [] : ['hidden']
  if (o.state === 'outside' || o.state === 'no-samples' || o.state === 'occluded') return [o.state]
  const reasons: string[] = []
  if (!criteria.allowClipped && o.clippedBy.length) reasons.push('clipped')
  if ((o.visibleFraction ?? 0) < criteria.minFraction) reasons.push('fraction')
  if (o.visiblePixels < criteria.minPixels) reasons.push('pixels')
  return reasons
}

export function checkVisibility(objects: Sample['objects'], criteria: Criteria) {
  const failures: Sample['failures'] = {}
  for (const [name, object] of Object.entries(objects)) {
    const reasons = violations(object, criteria)
    if (reasons.length) failures[name] = reasons
  }
  return failures
}

export function summarize(samples: Sample[], criteria: Criteria) {
  const first = samples.find((s) => Object.keys(s.failures).length)
  const last = samples.at(-1)!
  const { replay, start, end, stride, minFraction, minPixels, allowHidden, allowClipped } = criteria
  const objects = Object.fromEntries(
    Object.keys(last.objects).map((name) => {
      let lowest: {
        tick: number
        fraction: number
        visiblePixels: number
        projectedPixels: number
      } | null = null
      const states: Record<string, number> = {}
      const blockers = new Map<string, number>()
      const intervals: { first: number; last: number; count: number }[] = []
      let consecutive = false,
        failedSamples = 0
      for (const sample of samples) {
        const observation = sample.objects[name]
        if (
          observation.visibleFraction != null &&
          (!lowest || observation.visibleFraction < lowest.fraction)
        ) {
          lowest = {
            tick: sample.tick,
            fraction: observation.visibleFraction,
            visiblePixels: observation.visiblePixels,
            projectedPixels: observation.projectedPixels,
          }
        }
        states[observation.state] = (states[observation.state] ?? 0) + 1
        if (!sample.failures[name]) {
          consecutive = false
          continue
        }
        failedSamples++
        if (!consecutive) intervals.push({ first: sample.tick, last: sample.tick, count: 0 })
        consecutive = true
        const interval = intervals.at(-1)!
        interval.last = sample.tick
        interval.count++
        for (const b of observation.blockers ?? [])
          blockers.set(b.object, (blockers.get(b.object) ?? 0) + b.pixels)
      }
      const longest = intervals.reduce<(typeof intervals)[number] | null>(
        (best, i) => (!best || best.count < i.count ? i : best),
        null,
      )
      return [
        name,
        {
          states,
          lowest,
          failedSamples,
          intervalCount: intervals.length,
          first: intervals[0] ?? null,
          longest,
          blockers: [...blockers]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([object, pixels]) => ({ object, pixels })),
        },
      ]
    }),
  )
  return {
    passed: !first,
    firstFailure: first ? { tick: first.tick, objects: first.failures } : null,
    settings: {
      start,
      stride,
      minFraction,
      minPixels,
      allowHidden,
      allowClipped,
      end: end ?? totalTicks(replay.inputs),
    },
    samples: samples.length,
    finalTick: last.tick,
    finalStatus: last.status,
    finalScore: last.score,
    objects,
  }
}
