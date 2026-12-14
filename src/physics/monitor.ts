import { expandedPhysics } from '../game/prefabs.js'
import type { Frame } from '../types.js'
import { z } from 'zod'
import { id } from '../id.js'
import type { ImpactReport } from './impact-audit.js'
import type { PhysicsWorld } from '../physics.js'

const metric = z.enum(['speedMmS', 'spinRadS', 'forceN', 'torqueNmm'])
export const physicalStop = z.strictObject({
  kind: z.literal('physics'),
  entity: id,
  metric,
  atLeast: z.number().positive().describe('Stop on the first completed tick at or above this magnitude'),
})
type PhysicalHit = z.output<typeof physicalStop> & { tick: number; value: number }
type Peak = { value: number; tick: number }
type Peaks = Record<z.output<typeof metric>, Peak>
type Session = Pick<PhysicsWorld, 'motion' | 'appliedLoad'>
type Threshold = z.output<typeof physicalStop>

function measure(session: Session, name: string) {
  const motion = session.motion(name)
  const load = session.appliedLoad(name)
  return {
    motion,
    load,
    values: {
      speedMmS: Math.hypot(...motion.velocityMmS),
      spinRadS: Math.hypot(...motion.spinRadS),
      forceN: load ? Math.hypot(...load.newtons) : 0,
      torqueNmm: load ? Math.hypot(...load.torqueNmm) : 0,
    },
  }
}

export const contactPair = z
  .tuple([id, id])
  .refine(([a, b]) => a !== b, 'Contact requires distinct bodies')
const phase = z.enum(['begin', 'end']).describe('First touching tick or first subsequent separated tick')
export const simulationStop = z.discriminatedUnion('kind', [
  physicalStop,
  z.strictObject({
    kind: z.literal('strandOverlap'),
    entity: id,
    atLeastMm2: z
      .number()
      .positive()
      .describe(
        'Stop on the first completed tick with a tapered-link squared deficit at least this large in mm²',
      ),
  }),
  z
    .strictObject({ kind: z.literal('violation') })
    .describe('Stop at the first native rigid contact audit failure'),
  z.strictObject({ kind: z.literal('selfContact'), entity: id, phase }),
  z.strictObject({
    kind: z.literal('contact'),
    pair: contactPair,
    phase,
  }),
])
export type SimulationStop = z.output<typeof simulationStop>

type ContactStop = Extract<SimulationStop, { kind: 'contact' | 'selfContact' }>
export type SimulationHit =
  | PhysicalHit
  | (Extract<SimulationStop, { kind: 'strandOverlap' }> & { tick: number; value: number })
  | (ContactStop & { tick: number })
  | ({ kind: 'violation' } & NonNullable<ImpactReport['firstViolation']>)

export function monitorStrands(
  frame: Frame,
  session: Pick<PhysicsWorld, 'strandState'>,
  stop: Extract<SimulationStop, { kind: 'strandOverlap' }>,
) {
  const dynamics = frame.scene.fibers?.[stop.entity]?.dynamics
  if (!dynamics?.selfCollision && !dynamics?.collisionGroup)
    throw Error('Expected dynamic fibers with selfCollision or collisionGroup enabled: ' + stop.entity)
  return (tick: number) => {
    const value = session.strandState(stop.entity)[stop.entity].maxSquaredDeficitMm2!
    return value >= stop.atLeastMm2 ? { ...stop, tick, value } : null
  }
}

export function monitorViolations(session: Pick<PhysicsWorld, 'diagnostics' | 'firstViolation'>) {
  if (!session.diagnostics()?.impacts) throw Error('Violation breakpoints require native physics')
  return {
    inspect() {
      const failure = session.firstViolation()
      return failure ? { kind: 'violation' as const, ...failure } : null
    },
    summary: () => session.diagnostics()!.impacts!,
  }
}

export function monitorContact(frame: Frame, stop: ContactStop) {
  const bodies = expandedPhysics(frame.scene)?.bodies
  if (stop.kind === 'selfContact') {
    if (!frame.scene.physics?.cloth?.[stop.entity]?.selfCollision)
      throw Error('Expected cloth with selfCollision enabled: ' + stop.entity)
  } else
    for (const name of stop.pair)
      if (!bodies || (!Object.hasOwn(bodies, name) && !frame.scene.physics?.cloth?.[name]))
        throw Error('Unknown physics body ' + name)
  let touching = false
  return (tick: number, now: boolean) => {
    const match = now !== touching && now === (stop.phase === 'begin')
    touching = now
    return match ? { ...stop, tick } : null
  }
}

export function observedNames(names?: string[], stop?: SimulationStop) {
  return [...new Set([...(names ?? []), ...(stop?.kind === 'physics' ? [stop.entity] : [])])]
}

// Keep only the current readings and earliest maxima, regardless of replay length.
export function monitorMotion(session: Session, observe: string[], stop?: Threshold) {
  const peaks: Record<string, Peaks> = Object.create(null)
  const latest = new Map<string, ReturnType<typeof measure>>()
  function inspect(tick: number) {
    let hit: PhysicalHit | undefined
    for (const name of observe) {
      const reading = measure(session, name)
      latest.set(name, reading)
      const best = (peaks[name] ??= {} as Peaks)
      for (const key of metric.options) {
        const value = reading.values[key]
        if (!best[key] || value > best[key].value) best[key] = { tick, value }
      }
      if (tick && stop?.entity === name) {
        const value = reading.values[stop.metric]
        if (value >= stop.atLeast) hit = { ...stop, tick, value }
      }
    }

    return hit
  }
  return {
    inspect,
    peaks,
    motion: () => Object.fromEntries(Array.from(latest, ([name, r]) => [name, r.motion] as const)),
    loads: () =>
      Object.fromEntries(
        Array.from(latest).flatMap(([name, r]) => (r.load ? [[name, r.load] as const] : [])),
      ),
  }
}
