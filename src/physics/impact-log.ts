import type { Scene } from '../types.js'
import { expandedPhysics } from '../game/prefabs.js'
import { z } from 'zod'
import { contactPair } from './monitor.js'

export const impactBounds = {
  minClosingMmS: z.number().nonnegative().default(0),
  maxClosingMmS: z.number().nonnegative().optional(),
  minNormalImpulseKgMmS: z.number().nonnegative().default(0),
  maxNormalImpulseKgMmS: z.number().nonnegative().optional(),
}
type Bounds = z.output<z.ZodObject<typeof impactBounds>>
export function validImpactBounds(b: Bounds) {
  return (
    b.minClosingMmS <= (b.maxClosingMmS ?? Infinity) &&
    b.minNormalImpulseKgMmS <= (b.maxNormalImpulseKgMmS ?? Infinity)
  )
}

export function matchesImpact(event: ImpactEvent, b: Bounds) {
  return (
    event.closingMmS >= b.minClosingMmS &&
    event.closingMmS <= (b.maxClosingMmS ?? Infinity) &&
    event.normalImpulseKgMmS >= b.minNormalImpulseKgMmS &&
    event.normalImpulseKgMmS <= (b.maxNormalImpulseKgMmS ?? Infinity)
  )
}

export const impactLogSchema = z
  .strictObject({
    pair: contactPair.optional().describe('Either order, using body names, including compound roots.'),
    ...impactBounds,
    offset: z.int().nonnegative().default(0),
    limit: z.int().min(1).max(1000).default(100),
  })
  .refine(validImpactBounds, 'Impact minimum exceeds maximum')
  .describe(
    'Rigid contact impulses in time order, including repeated contacts and unsampled ticks. Times are solver times.',
  )

// Zero-based integration index and normalized time in this substep.
export function impactTime(index: number, substeps: number, dt: number, within: number) {
  const local = index % substeps
  return {
    tick: Math.floor(index / substeps) + 1,
    substep: local + 1,
    fraction: (local + within) / substeps,
    seconds: (index + within) * dt,
  }
}

export type ImpactEvent = {
  tick: number
  substep: number
  subdivision: number
  fraction: number
  seconds: number
  pair: [string, string]
  colliders: [string, string]
  normal: number[]
  pointMm: number[]
  impulseComponents: 'full' | 'normal'
  impulseKgMmS: number[]
  normalImpulseKgMmS: number
  closingMmS: number
  points: number
}

export type ImpactSink = (event: ImpactEvent) => void

export type ImpactLogOptions = z.input<typeof impactLogSchema>
export function impactLog(scene: Scene, options: ImpactLogOptions) {
  const bounds = impactLogSchema.parse(options)
  const { pair, offset, limit } = bounds
  if (pair) {
    const bodies = expandedPhysics(scene)?.bodies
    for (const name of pair)
      if (!bodies || !Object.hasOwn(bodies, name)) throw Error('Unknown impact log body: ' + name)
  }
  const events: ImpactEvent[] = []
  let total = 0
  function record(event: ImpactEvent) {
    if (pair && !(event.pair.includes(pair[0]) && event.pair.includes(pair[1]))) return
    if (!matchesImpact(event, bounds)) return
    if (total++ >= offset && events.length < limit) events.push(event)
  }
  return {
    record,
    result: () => ({
      events,
      total,
      nextOffset: total > offset + events.length ? offset + events.length : null,
    }),
  }
}
