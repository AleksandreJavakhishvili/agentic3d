import { ballisticSchema, watchBallistic } from '../physics/ballistic.js'
import type { WalkPush } from '../physics/walk-push.js'
import type { SignalLog } from './signals.js'
import { motionReferences, referenceShape } from '../physics.js'
import type { SupportHit } from '../physics/support.js'
import type { RayTransit } from '../physics/ray-transit.js'
import type { Crossing } from '../physics/joint-crossing.js'
import type { JointObserver } from '../physics/joint-audit.js'
import { impactLogSchema, impactLog, type ImpactEvent } from '../physics/impact-log.js'
import { vehicleBudget } from '../physics/vehicle.js'
import { sensorBudget } from '../physics/sensors.js'
import {
  monitorMotion,
  energyHit,
  energyOption,
  monitorViolations,
  solverCounter,
  monitorStrands,
  isStrandStop,
  observedNames,
  simulationStop,
  monitorContact,
  monitorQueries,
  transitOptions,
  monitorSensor,
  type SimulationHit,
} from '../physics/monitor.js'
import { id } from '../id.js'
import { castsSchema } from '../physics/shape-casts.js'
import { raysSchema, rayCount } from '../physics/rays.js'
import { z } from 'zod'
import { inputSchema } from './inputs.js'
import { totalTicks } from '../recording.js'
import type { Frame } from '../types.js'
import { eventType, ruleDecision, type GameEvent, type ProbeResult, type RuleDecision } from './rules.js'
import { expandedPhysics } from './prefabs.js'
import { createSession, runInputs } from './session.js'

export const traceShape = {
  inputs: inputSchema,
  ...referenceShape,
  ballistic: ballisticSchema.optional(),
  impactLog: impactLogSchema.optional(),
  energy: energyOption,
  observe: z
    .array(id)
    .min(1)
    .max(16)
    .optional()
    .describe(
      'Dynamic bodies and walking characters for motion, applied loads and peaks over every replay tick',
    ),
  casts: castsSchema.optional(),
  rays: raysSchema.optional(),
  watch: z.array(z.string().min(1)).min(1).max(16).optional().describe('Object names, default player'),
  stride: z.int().positive().default(30),
  offset: z.int().nonnegative().default(0).describe('Skip this many timeline entries'),
  limit: z.int().min(1).max(2048).default(256),
  stop: z
    .discriminatedUnion('kind', [
      ...simulationStop.options,
      z.strictObject({
        kind: z.literal('rule'),
        index: z.int().nonnegative(),
        decision: ruleDecision.default('fired'),
      }),
      z.strictObject({
        kind: z.literal('event'),
        type: eventType,
        entity: z.string().optional(),
      }),
    ])
    .optional()
    .describe('Stop after the first matching tick. Rule indices start at zero.'),
}
type Entry =
  | ({ kind: 'event' } & GameEvent)
  | {
      kind: 'rule'
      tick: number
      index: number
      decision: RuleDecision
      impact?: ImpactEvent
      crossing?: Crossing
      probe?: ProbeResult
      push?: WalkPush
      support?: SupportHit
      transit?: RayTransit
    }

export async function traceGame(
  frame: Frame,
  options: z.output<z.ZodObject<typeof traceShape>>,
  onJointSolve?: JointObserver,
  signals?: SignalLog,
) {
  const game = frame.scene.game
  if (!game || !('mode' in game) || game.mode !== 'sandbox') throw Error('Expected sandbox game')
  const { stop, inputs, offset, limit, stride } = options
  const observe = observedNames(options.observe, stop?.kind === 'physics' ? stop : undefined)
  const watch = [...new Set(options.watch ?? [game.player])]
  const physics = expandedPhysics(frame.scene)
  const jointMap = physics?.joints ?? {}
  if (
    stop?.kind === 'event' &&
    stop.type === 'motor' &&
    stop.entity !== undefined &&
    !Object.hasOwn(jointMap, stop.entity)
  )
    throw Error('Unknown joint ' + stop.entity)
  for (const name of [
    ...watch,
    ...(stop?.kind === 'event' && stop.type !== 'motor' && stop.entity !== undefined
      ? [stop.entity]
      : []),
  ])
    if (!Object.hasOwn(frame.model.objects, name)) throw Error('Unknown entity ' + name)
  if (stop?.kind === 'rule' && stop.index >= game.rules.length) throw Error('Unknown rule ' + stop.index)
  const mutableFilters = new Set(
    game.rules.flatMap((rule) =>
      rule.actions.flatMap((a) => (a.type === 'collisions' ? [a.target] : [])),
    ),
  )
  const total = totalTicks(inputs)
  if (
    (Math.ceil(total / stride) + 1) *
      (vehicleBudget(physics?.bodies) +
        sensorBudget(physics, mutableFilters) +
        Object.values(physics?.bodies ?? {}).filter((b) => b.type === 'kinematic' && b.walk).length +
        watch.length +
        observe.length +
        Object.keys(jointMap).length +
        (options.casts?.length ?? 0) +
        rayCount(options.rays)) >
    4096
  )
    throw Error('Too many watched poses, increase stride')
  const timeline: Entry[] = []
  const rules = game.rules.map((_, index) => ({
    index,
    fired: 0,
    once: 0,
    minScore: 0,
    touching: 0,
    probe: 0,
  }))
  let count = 0
  let breakpoint: Entry | SimulationHit | null = null
  function record(entry: Entry, match: boolean) {
    if (match && !breakpoint) breakpoint = entry
    if (count++ >= offset && timeline.length < limit) timeline.push(entry)
  }
  const energy = options.energy || stop?.kind === 'energyGain'
  const log = options.impactLog && impactLog(frame.scene, options.impactLog)
  const reference = motionReferences(frame, options)
  const session = await createSession(frame, {
    onLoadCommand: reference?.onLoadCommand,
    onMotorTarget: reference?.onMotorTarget,
    onJointMotion: reference?.onJointMotion,
    onJointSolve,
    rayTransit: transitOptions(options.rays, stop),
    solverStop: stop?.kind === 'solver' ? stop : undefined,
    jointResiduals: stop?.kind === 'jointResidual' ? stop : undefined,
    pushStop: stop?.kind === 'walkPush' ? stop : undefined,
    supportStop: stop?.kind === 'support' ? stop : undefined,
    jointStop: stop?.kind === 'joint' ? stop : undefined,
    onImpact: log?.record,
    energy,
    auditImpacts: stop?.kind === 'violation',
    event(e) {
      signals?.record(e.tick, e)
      record(
        { kind: 'event', ...e },
        stop?.kind === 'event' &&
          e.type === stop.type &&
          (stop.entity === undefined || stop.entity === e.entity || stop.entity === e.other),
      )
    },
    rule(tick, index, decision, impact, crossing, probe, transit, support, push) {
      signals?.record(tick, { rule: index, decision })
      rules[index][decision]++
      record(
        {
          kind: 'rule',
          tick,
          index,
          decision,
          ...(impact && { impact }),
          ...(crossing && { crossing }),
          ...(probe && { probe }),
          ...(support && { support }),
          ...(push && { push }),
          ...(transit && { transit }),
        },
        stop?.kind === 'rule' && stop.index === index && stop.decision === decision,
      )
    },
  })
  try {
    const ballistic = options.ballistic && watchBallistic(frame, session, options.ballistic)
    const fiberStop = isStrandStop(stop) ? monitorStrands(frame, session, stop) : undefined
    const verification = stop?.kind === 'violation' ? monitorViolations(session) : undefined
    const monitor = monitorMotion(session, observe, stop?.kind === 'physics' ? stop : undefined)
    const readRays = options.rays ? session.prepareRays(options.rays) : undefined
    function sample() {
      const {
        ticks,
        status,
        score,
        transforms,
        hidden,
        camera,
        collisionOverrides,
        cloth,
        strands,
        joints,
        sensors,
        characters,
        vehicles,
      } = session.snapshot()
      const objects = Object.fromEntries(
        watch.map((name) => [
          name,
          {
            ...(strands?.[name] ? { strands: strands[name] } : {}),
            ...(cloth?.[name] ? { cloth: cloth[name] } : {}),
            matrix: transforms[name] ?? frame.model.objects[name].matrix.slice(),
            visible: !hidden.includes(name),
            ...(collisionOverrides?.[name] ? { collidesWith: collisionOverrides[name] } : {}),
          },
        ]),
      )
      return {
        tick: ticks,
        ...(vehicles ? { vehicles } : {}),
        ...(characters ? { characters } : {}),
        ...(sensors ? { sensors } : {}),
        ...(joints ? { joints } : {}),
        ...(energy ? { energy: session.energy() } : {}),
        status,
        score,
        objects,
        ...(observe.length
          ? {
              motion: monitor.motion(),
              appliedLoads: monitor.loads(),
            }
          : {}),
        ...(options.casts ? session.castReport(options.casts) : {}),
        ...(readRays ? { hits: readRays() } : {}),
        ...(camera ? { camera } : {}),
      }
    }
    const queryStop = monitorQueries(session, options, stop)
    const sensorStop = stop?.kind === 'sensor' ? monitorSensor(frame, session, stop) : undefined
    const contact =
      stop?.kind === 'contact' || stop?.kind === 'selfContact' ? monitorContact(frame, stop) : undefined
    monitor.inspect(0)
    const samples = [sample()]
    runInputs(session, inputs, (tick) => {
      ballistic?.inspect(tick)
      if (observe.length) breakpoint = monitor.inspect(tick) ?? breakpoint
      if (stop?.kind === 'energyGain') breakpoint = energyHit(stop, session)
      if (fiberStop) breakpoint = fiberStop(tick)
      if (stop?.kind === 'walkPush') {
        const hit = session.pushStop()
        if (hit) breakpoint = { kind: 'walkPush', tick, ...hit }
      }
      if (stop?.kind === 'support') {
        const hit = session.supportStop()
        if (hit) breakpoint = { kind: 'support', tick, ...hit }
      }
      if (stop?.kind === 'joint') {
        const hit = session.jointStop()
        if (hit) breakpoint = { kind: 'joint', tick, ...hit }
      }
      if (stop?.kind === 'rayTransit') breakpoint = session.rayTransit()
      if (queryStop) breakpoint = queryStop(tick)
      if (sensorStop) breakpoint = sensorStop(tick)
      if (verification) breakpoint = verification.inspect()
      if (stop?.kind === 'solver') breakpoint = session.solverHit()
      if (stop?.kind === 'jointResidual') breakpoint = session.jointResiduals!.hit()
      if (contact && stop?.kind === 'selfContact')
        breakpoint = contact(tick, session.selfContact(stop.entity))
      if (contact && stop?.kind === 'contact') breakpoint = contact(tick, session.touching(...stop.pair))
      if (tick % stride === 0 || tick === total || session.finished || breakpoint) samples.push(sample())
      return !!breakpoint
    })
    return {
      backend: session.backend,
      dt: session.dt,
      samples,
      rules,
      timeline,
      ...reference?.report(),
      ...(ballistic && { ballistic: ballistic.report() }),
      ...(log ? { impactLog: log.result() } : {}),
      count,
      nextOffset: offset + limit < count ? offset + limit : null,
      ...(observe.length ? { peaks: monitor.peaks } : {}),
      ...(stop?.kind === 'solver' ? { solverCounter: solverCounter(session, stop) } : {}),
      ...(session.jointResiduals ? { jointResiduals: session.jointResiduals.summary() } : {}),
      ...(verification ? { impactAudit: verification.summary() } : {}),
      breakpoint: breakpoint as Entry | SimulationHit | null,
    }
  } finally {
    session.free()
  }
}
