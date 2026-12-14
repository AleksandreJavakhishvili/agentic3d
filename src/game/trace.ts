import { id } from '../id.js'
import { raysSchema } from '../physics/rays.js'
import { z } from 'zod'
import { inputSchema } from './inputs.js'
import { totalTicks } from '../recording.js'
import type { Frame } from '../types.js'
import { eventType, ruleDecision, type GameEvent, type RuleDecision } from './rules.js'
import { createSession, runInputs } from './session.js'

const metric = z.enum(['speedMmS', 'spinRadS', 'forceN', 'torqueNmm'])
const physicalStop = z.strictObject({
  kind: z.literal('physics'),
  entity: id,
  metric,
  atLeast: z.number().positive().describe('Stop on the first completed tick at or above this magnitude'),
})
type PhysicalHit = z.output<typeof physicalStop> & { tick: number; value: number }
type Peak = { value: number; tick: number }
type Peaks = Record<z.output<typeof metric>, Peak>
type Session = Awaited<ReturnType<typeof createSession>>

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

export const traceShape = {
  inputs: inputSchema,
  observe: z
    .array(id)
    .min(1)
    .max(16)
    .optional()
    .describe('Dynamic bodies for motion, applied loads and peaks over every replay tick'),
  rays: raysSchema.optional(),
  watch: z.array(z.string().min(1)).min(1).max(16).optional().describe('Object names, default player'),
  stride: z.int().positive().default(30),
  offset: z.int().nonnegative().default(0).describe('Skip this many timeline entries'),
  limit: z.int().min(1).max(2048).default(256),
  stop: z
    .discriminatedUnion('kind', [
      physicalStop,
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
  ({ kind: 'event' } & GameEvent) | { kind: 'rule'; tick: number; index: number; decision: RuleDecision }

export async function traceGame(frame: Frame, options: z.output<z.ZodObject<typeof traceShape>>) {
  const game = frame.scene.game
  if (!game || !('mode' in game) || game.mode !== 'sandbox') throw Error('Expected sandbox game')
  const { stop, inputs, offset, limit, stride } = options
  const observe = [
    ...new Set([...(options.observe ?? []), ...(stop?.kind === 'physics' ? [stop.entity] : [])]),
  ]
  const watch = [...new Set(options.watch ?? [game.player])]
  for (const name of [
    ...watch,
    ...(stop?.kind === 'event' && stop.entity !== undefined ? [stop.entity] : []),
  ])
    if (!Object.hasOwn(frame.model.objects, name)) throw Error('Unknown entity ' + name)
  if (stop?.kind === 'rule' && stop.index >= game.rules.length) throw Error('Unknown rule ' + stop.index)
  const total = totalTicks(inputs)
  if (
    (Math.ceil(total / stride) + 1) * (watch.length + observe.length + (options.rays?.length ?? 0)) >
    4096
  )
    throw Error('Too many watched poses, increase stride')
  const timeline: Entry[] = []
  const rules = game.rules.map((_, index) => ({ index, fired: 0, once: 0, minScore: 0, touching: 0 }))
  let count = 0
  let breakpoint: Entry | PhysicalHit | null = null
  function record(entry: Entry, match: boolean) {
    if (match && !breakpoint) breakpoint = entry
    if (count++ >= offset && timeline.length < limit) timeline.push(entry)
  }
  const session = await createSession(frame, {
    event(e) {
      record(
        { kind: 'event', ...e },
        stop?.kind === 'event' &&
          e.type === stop.type &&
          (stop.entity === undefined || stop.entity === e.entity || stop.entity === e.other),
      )
    },
    rule(tick, index, decision) {
      rules[index][decision]++
      record(
        { kind: 'rule', tick, index, decision },
        stop?.kind === 'rule' && stop.index === index && stop.decision === decision,
      )
    },
  })
  try {
    const peaks: Record<string, Peaks> = Object.create(null)
    const latest = new Map<string, ReturnType<typeof measure>>()
    function inspect(tick: number) {
      for (const name of observe) {
        const reading = measure(session, name)
        latest.set(name, reading)
        const best = (peaks[name] ??= {} as Peaks)
        for (const key of metric.options) {
          const value = reading.values[key]
          if (!best[key] || value > best[key].value) best[key] = { tick, value }
        }
        if (tick && stop?.kind === 'physics' && stop.entity === name) {
          const value = reading.values[stop.metric]
          if (value >= stop.atLeast) breakpoint = { ...stop, tick, value }
        }
      }
    }
    function sample() {
      const { ticks, status, score, transforms, hidden, camera, collisionOverrides } = session.snapshot()
      const objects = Object.fromEntries(
        watch.map((name) => [
          name,
          {
            matrix: transforms[name] ?? frame.model.objects[name].matrix.slice(),
            visible: !hidden.includes(name),
            ...(collisionOverrides?.[name] ? { collidesWith: collisionOverrides[name] } : {}),
          },
        ]),
      )
      return {
        tick: ticks,
        status,
        score,
        objects,
        ...(observe.length
          ? {
              motion: Object.fromEntries(Array.from(latest, ([name, r]) => [name, r.motion] as const)),
              appliedLoads: Object.fromEntries(
                Array.from(latest).flatMap(([name, r]) => (r.load ? [[name, r.load] as const] : [])),
              ),
            }
          : {}),
        ...(options.rays ? { hits: session.castRays(options.rays) } : {}),
        ...(camera ? { camera } : {}),
      }
    }
    inspect(0)
    const samples = [sample()]
    runInputs(session, inputs, (tick) => {
      if (observe.length) inspect(tick)
      if (tick % stride === 0 || tick === total || session.finished || breakpoint) samples.push(sample())
      return !!breakpoint
    })
    return {
      backend: session.backend,
      dt: session.dt,
      samples,
      rules,
      timeline,
      count,
      nextOffset: offset + limit < count ? offset + limit : null,
      ...(observe.length ? { peaks } : {}),
      breakpoint: breakpoint as Entry | PhysicalHit | null,
    }
  } finally {
    session.free()
  }
}
