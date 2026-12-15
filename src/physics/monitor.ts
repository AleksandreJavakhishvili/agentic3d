import type { ShapeCast, ShapeHit } from './shape-casts.js'
import { jointResidualStop, type JointResidualHit } from './joint-residual.js'
import { crossingFields, type Crossing } from './joint-crossing.js'
import { expandedPhysics } from '../game/prefabs.js'
import type { Frame } from '../types.js'
import { z } from 'zod'
import { id } from '../id.js'
import type { ImpactReport } from './impact-audit.js'
import type { PhysicsWorld, Solver } from '../physics.js'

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
export const energyOption = z
  .boolean()
  .optional()
  .describe(
    'Track mechanical energy and work in joules at every substep. Native includes per-motor work. Requires undriven supports and explicit fiber mass. Excludes cloth, wheel drives and Rapier motors.',
  )
const solverStop = z.strictObject({
  kind: z.literal('solver'),
  metric: z.enum([
    'velocityLimitHits',
    'frictionBudgetHits',
    'velocityPasses',
    'normalBlocks',
    'frictionBlocks',
    'peakFactorEntries',
    'peakFrictionEntries',
    'pairChecks',
    'narrowPhaseTests',
    'sphereSplits',
    'boxSplits',
    'cylinderSplits',
    'motorExtraSteps',
    'motorRelaxedIntervals',
  ]),
  atLeast: z
    .int()
    .positive()
    .describe(
      'Cumulative native counter or peak since world creation. Save the first authored substep reaching this threshold and finish its tick.',
    ),
})
export type SolverStop = z.output<typeof solverStop>
export type SolverHit = SolverStop & { tick: number; substep: number; previous: number; value: number }

export function solverCounter(
  source: Partial<Pick<PhysicsWorld, 'diagnostics'>>,
  { metric }: SolverStop,
) {
  const value = source.diagnostics?.()?.[metric]
  if (value === undefined)
    throw Error('Solver breakpoints require native physics and an available counter: ' + metric)
  return { metric, value }
}

export function monitorSolver(input: SolverStop, solver: Solver) {
  const stop = solverStop.parse(input)
  let previous = solverCounter(solver, stop).value
  let first: SolverHit | null = null
  return {
    record(tick: number, substep: number) {
      if (first) return
      const { value } = solverCounter(solver, stop)
      if (value >= stop.atLeast) first = { ...stop, tick, substep, previous, value }
      previous = value
    },
    hit: () => first && { ...first },
  }
}

export const simulationStop = z.discriminatedUnion('kind', [
  physicalStop,
  z.strictObject({
    kind: z.literal('cast'),
    index: z
      .int()
      .min(0)
      .max(31)
      .describe('Zero-based index in casts. Checked after every completed tick.'),
    phase: z
      .enum(['hit', 'miss', 'enter', 'exit', 'change'])
      .describe(
        'Match a hit or miss, a miss-to-hit or hit-to-miss transition, or any change of the nearest collider pair.',
      ),
  }),
  z.strictObject({ kind: z.literal('joint'), ...crossingFields }),
  z
    .strictObject({
      kind: z.literal('energyGain'),
      metric: z.enum(['cumulative', 'substep']),
      atLeastJ: z.number().positive(),
    })
    .describe(
      'Stop after the first tick reaching an energy gain threshold after subtracting external work',
    ),
  z.strictObject({
    kind: z.literal('strandLoad'),
    entity: id,
    metric: z.enum(['forceN', 'torqueNmm']),
    atLeast: z
      .number()
      .positive()
      .describe(
        'Stop on the first tick whose peak substep load reaches this magnitude, including root contact impulses',
      ),
  }),
  z
    .strictObject({ kind: z.literal('strandSweep'), entity: id })
    .describe('Stop on the first tick with a swept strand correction in this layer'),
  z
    .strictObject({ kind: z.literal('strandSolid'), entity: id, body: id.optional() })
    .describe('Stop after the first tick with a strand correction against a named rigid body.'),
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
  solverStop,
  jointResidualStop,
  z
    .strictObject({ kind: z.literal('violation') })
    .describe('Stop at the first native rigid contact audit failure'),
  z.strictObject({ kind: z.literal('sensor'), entity: id, other: id, phase }),
  z.strictObject({ kind: z.literal('selfContact'), entity: id, phase }),
  z.strictObject({
    kind: z.literal('contact'),
    pair: contactPair,
    phase,
  }),
])
export type SimulationStop = z.output<typeof simulationStop>

type CastStop = Extract<SimulationStop, { kind: 'cast' }>
type ContactStop = Extract<SimulationStop, { kind: 'contact' | 'selfContact' }>
export type SimulationHit =
  | (CastStop & { tick: number; previous: ShapeHit | null; current: ShapeHit | null })
  | PhysicalHit
  | SolverHit
  | JointResidualHit
  | ({ kind: 'joint'; tick: number } & Crossing)
  | (Extract<SimulationStop, { kind: 'sensor' }> & { tick: number; substep: number })
  | (Extract<SimulationStop, { kind: 'energyGain' }> & { tick: number; substep: number; valueJ: number })
  | (Extract<SimulationStop, { kind: 'strandLoad' }> & {
      tick: number
      body: string
      substep: number
      value: number
      vector: [number, number, number]
    })
  | (Extract<SimulationStop, { kind: 'strandSweep' }> & { tick: number; fraction: number })
  | (Extract<SimulationStop, { kind: 'strandSolid' }> & { tick: number; body: string })
  | (Extract<SimulationStop, { kind: 'strandOverlap' }> & { tick: number; value: number })
  | (ContactStop & { tick: number })
  | ({ kind: 'violation' } & NonNullable<ImpactReport['firstViolation']>)

type StrandStop = Extract<
  SimulationStop,
  { kind: 'strandLoad' | 'strandOverlap' | 'strandSweep' | 'strandSolid' }
>
export function isStrandStop(stop?: { kind: string }): stop is StrandStop {
  return (
    stop?.kind === 'strandSolid' ||
    stop?.kind === 'strandLoad' ||
    stop?.kind === 'strandOverlap' ||
    stop?.kind === 'strandSweep'
  )
}

export function monitorStrands(
  frame: Frame,
  session: Pick<PhysicsWorld, 'strandState' | 'strandLoad'>,
  stop: StrandStop,
) {
  if (stop.kind === 'strandLoad') {
    if (!frame.scene.physics?.strandNodeMassKg)
      throw Error('Strand load breakpoints require physics.strandNodeMassKg')
    if (!session.strandLoad(stop.entity))
      throw Error('Expected a dynamic fiber layer attached to a physics body: ' + stop.entity)
    return (tick: number) => {
      const load = session.strandLoad(stop.entity)!
      const peak = stop.metric === 'forceN' ? load.peakForceN : load.peakTorqueNmm
      return peak.value >= stop.atLeast ? { ...stop, tick, body: load.body, ...peak } : null
    }
  }
  const dynamics = frame.scene.fibers?.[stop.entity]?.dynamics
  if (stop.kind === 'strandSolid') {
    if (!dynamics?.solidContacts || (stop.body && !dynamics.solidContacts.includes(stop.body)))
      throw Error('Expected solidContacts for strand breakpoint: ' + stop.entity)
    return (tick: number) => {
      const bodies = session.strandState(stop.entity)[stop.entity].solidContact!.bodies
      const body = stop.body ?? bodies[0]
      return body && bodies.includes(body) ? { ...stop, body, tick } : null
    }
  }
  if (!dynamics?.selfCollision && !dynamics?.collisionGroup)
    throw Error('Expected dynamic fibers with selfCollision or collisionGroup enabled: ' + stop.entity)
  if (
    stop.kind === 'strandSweep' &&
    !dynamics.ccd &&
    !Object.values(frame.scene.fibers ?? {}).some(
      ({ dynamics: other }) =>
        dynamics.collisionGroup && other?.collisionGroup === dynamics.collisionGroup && other.ccd,
    )
  )
    throw Error('Expected strand CCD in the collision group: ' + stop.entity)
  return (tick: number) => {
    const state = session.strandState(stop.entity)[stop.entity]
    if (stop.kind === 'strandSweep') {
      const fraction = state.firstSweepFraction
      return fraction == null ? null : { ...stop, tick, fraction }
    }
    const value = state.maxSquaredDeficitMm2!
    return value >= stop.atLeastMm2 ? { ...stop, tick, value } : null
  }
}

export function energyHit(
  stop: Extract<SimulationStop, { kind: 'energyGain' }>,
  session: Pick<PhysicsWorld, 'energy'>,
) {
  const report = session.energy()!
  const peak = stop.metric === 'substep' ? report.peakRise : report.peakGain
  return peak.valueJ >= stop.atLeastJ ? { ...stop, ...peak } : null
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

export function monitorSensor(
  frame: Frame,
  world: Pick<PhysicsWorld, 'sensorState'>,
  stop: Extract<SimulationStop, { kind: 'sensor' }>,
) {
  const bodies = expandedPhysics(frame.scene)?.bodies
  if (!bodies?.[stop.entity]?.sensor) throw Error('Expected rigid sensor ' + stop.entity)
  if (!Object.hasOwn(bodies, stop.other) || bodies[stop.other].sensor)
    throw Error('Expected nonsensor rigid body ' + stop.other)
  return (tick: number) => {
    const event = world
      .sensorState()
      ?.events.find((e) => e.sensor === stop.entity && e.other === stop.other && e.phase === stop.phase)
    return event ? { ...stop, tick, substep: event.substep } : null
  }
}
export function monitorCast(
  world: Pick<PhysicsWorld, 'castShapes'>,
  casts: ShapeCast[] | undefined,
  stop: CastStop,
) {
  const query = casts?.[stop.index]
  if (!query) throw Error('Missing casts entry at index ' + stop.index)
  // Only the selected query needs to run between samples. The saved frame
  // still carries all requested queries and their full verification reports.
  const watch = [{ ...query, verify: false }]
  let last = world.castShapes(watch)[0]
  return (tick: number) => {
    const previous = last
    const current = world.castShapes(watch)[0]
    last = current
    const match = {
      hit: current !== null,
      miss: current === null,
      enter: previous === null && current !== null,
      exit: previous !== null && current === null,
      change:
        previous?.body !== current?.body ||
        previous?.part !== current?.part ||
        previous?.sourcePart !== current?.sourcePart,
    }[stop.phase]
    return match ? { ...stop, tick, previous, current } : null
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
      else if (bodies[name]?.sensor) throw Error('Use a sensor stop for ' + name)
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
