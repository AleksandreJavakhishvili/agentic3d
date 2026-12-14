import type { Scene } from '../types.js'
import { expandedPhysics } from '../game/prefabs.js'
import { z } from 'zod'
import { contactPair } from './monitor.js'

export const impactLogSchema = z
  .strictObject({
    pair: contactPair.optional().describe('Either order, using body names, including compound roots.'),
    minClosingMmS: z.number().nonnegative().default(0),
    minNormalImpulseKgMmS: z.number().nonnegative().default(0),
    offset: z.int().nonnegative().default(0),
    limit: z.int().min(1).max(1000).default(100),
  })
  .describe(
    'Native rigid contact impulses in solver order, including repeated contacts and unsampled ticks. Times are solver times.',
  )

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
  impulseKgMmS: number[]
  normalImpulseKgMmS: number
  closingMmS: number
  points: number
}

export type ImpactSink = (event: ImpactEvent) => void

export type ImpactLogOptions = z.input<typeof impactLogSchema>
export function impactLog(scene: Scene, options: ImpactLogOptions) {
  const { pair, minClosingMmS, minNormalImpulseKgMmS, offset, limit } = impactLogSchema.parse(options)
  if (pair) {
    const bodies = expandedPhysics(scene)?.bodies
    for (const name of pair)
      if (!bodies || !Object.hasOwn(bodies, name)) throw Error('Unknown impact log body: ' + name)
  }
  const events: ImpactEvent[] = []
  let total = 0
  function record(event: ImpactEvent) {
    if (pair && !(event.pair.includes(pair[0]) && event.pair.includes(pair[1]))) return
    if (event.closingMmS < minClosingMmS || event.normalImpulseKgMmS < minNormalImpulseKgMmS) return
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
