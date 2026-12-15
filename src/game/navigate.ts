import { expandedPhysics } from './prefabs.js'
import { z } from 'zod'
import { maxSweeps, pathShape, type PathPlan } from '../physics/path.js'
import { maxTicks, totalTicks } from '../recording.js'
import { createRecorder, inputTicks, inputSchema } from './inputs.js'
import { createSession } from './session.js'
import type { Frame } from '../types.js'

export const navigationShape = {
  ...pathShape,
  timing: z
    .strictObject({
      reroute: z
        .boolean()
        .optional()
        .describe('Try routing around the sampled motion of a blocking body before waiting.'),
      stride: z.int().min(1).max(600).default(6).describe('Additional wait ticks per retry.'),
      attempts: z.int().min(1).max(128).default(64),
      lead: z
        .int()
        .min(1)
        .max(12000)
        .optional()
        .describe('Ticks before a predicted impact to start braking.'),
    })
    .optional()
    .describe('Search for collision-free pauses around moving kinematic bodies.'),

  inputs: inputSchema.default([]).describe('Optional controls to replay before planning.'),
  maxTicks: z
    .int()
    .min(0)
    .max(12000)
    .default(2400)
    .describe('Additional movement budget. Zero returns the plan alone.'),
  tolerance: z.number().positive().max(10000).default(0.5).describe('Arrival radius in mm on XY.'),
}

type Options = z.output<z.ZodObject<typeof navigationShape>>
type Pause = { after: number; ticks: number; body: string }
type Impact = { body: string; tick: number }
type Trial = { ticks: number; impact?: Impact }

export function steering(braking: number, cornerTolerance: number, walking: boolean) {
  const quantize = (n: number) => Math.round(n * 64) / 64 || n
  let heading = { x: 0, y: 0 }
  return (dx: number, dy: number) => {
    const divisor = Math.max(braking, Math.hypot(dx, dy))
    const x = dx / divisor,
      y = dy / divisor
    if (!walking) return { x: quantize(x), y: quantize(y) }
    // Suppress numerical jitter so straight segments encode as one run.
    if (
      Math.hypot(dx - heading.x * divisor, dy - heading.y * divisor) >
      Math.min(0.001, cornerTolerance / 10)
    )
      heading = { x, y }
    return heading
  }
}

async function drive(
  frame: Frame,
  options: Options,
  pauses: Pause[],
  cached?: PathPlan,
  avoid?: string[],
) {
  const { game } = frame.scene
  if (!game || !('mode' in game) || game.mode !== 'sandbox') throw Error('Expected sandbox game')
  const { target, floor, inputs, margin, tolerance } = options
  if (totalTicks(inputs) + options.maxTicks > maxTicks) throw Error('Navigation exceeds recording limit')
  const from = game.player
  const control = game.entities[from]?.controller
  const body = expandedPhysics(frame.scene)?.bodies[from]
  const walk = body?.type === 'kinematic' ? body.walk : undefined
  if (walk && options.timing) throw Error('Gate timing requires a dynamic player controller')
  if (!control && !walk && options.maxTicks) throw Error('Navigation requires a player controller')
  const session = await createSession(frame)
  const recorder = createRecorder()
  try {
    for (const input of inputTicks(inputs)) {
      if (session.finished) break
      session.step(input)
      recorder.append(input)
    }
    const startTick = recorder.ticks
    const plan =
      cached ??
      session.planPath({
        from,
        target,
        floor,
        margin,
        deferKinematic: !!options.timing,
        sweep: avoid ? { bodies: avoid, ticks: options.maxTicks } : undefined,
      })
    let impact: Impact | undefined
    let pauseIndex = 0
    let next = 1
    const points = plan.waypoints
    let center = session.playerCenter()
    const remaining = () => Math.hypot(center.x - target[0], center.y - target[1])
    if (control || walk) {
      // Slow down before corners to let the velocity controller settle.
      const braking = walk
        ? walk.speed * session.dt
        : Math.max((control!.speed * 1.5) / control!.response, control!.speed * session.dt * 4)
      const cornerTolerance = walk
        ? Math.min(tolerance, braking * 0.01)
        : Math.min(tolerance, Math.max(0.05, margin * 0.4))
      const steer = steering(braking, cornerTolerance, !!walk)
      for (let tick = 0; tick < options.maxTicks && !session.finished && next < points.length; tick++) {
        let dx = points[next][0] - center.x,
          dy = points[next][1] - center.y
        while (next < points.length - 1 && Math.hypot(dx, dy) <= cornerTolerance) {
          next++
          dx = points[next][0] - center.x
          dy = points[next][1] - center.y
        }
        if (remaining() <= tolerance) break
        const pause = pauses[pauseIndex]
        const waiting = pause && tick >= pause.after
        if (waiting && tick + 1 >= pause.after + pause.ticks) pauseIndex++
        const input = waiting ? { x: 0, y: 0 } : steer(dx, dy)
        session.step(input)
        recorder.append(input)
        center = session.playerCenter()
        const blocker = plan.deferred?.find((body) => session.touching(from, body))
        if (blocker) {
          impact = { body: blocker, tick: recorder.ticks }
          break
        }
      }
    }
    const { status, ticks, score } = session.outcome()
    return {
      impact,
      lead: options.timing?.lead ?? Math.ceil(4 / ((control?.response ?? 10) * session.dt)),
      result: {
        backend: session.backend,
        dt: session.dt,
        startTick,
        ticks,
        status,
        score,
        plan,
        position: center.toArray(),
        remaining: remaining(),
        reached: remaining() <= tolerance,
        replay: recorder.snapshot(),
      },
    }
  } finally {
    session.free()
  }
}

// Pauses start at a tick relative to the end of the recorded prefix. If the
// obstacle reaches a stationary player, extending that pause cannot help.
// Move the braking point upstream without disturbing earlier crossings.
function adjustPauses(pauses: Pause[], body: string, hit: number, lead: number, stride: number) {
  const last = pauses.at(-1)
  const after = Math.max(0, hit - lead)
  if (!last || (last.body !== body && after > last.after + last.ticks)) {
    pauses.push({ body, after, ticks: stride })
    return true
  }
  if (hit <= last.after + last.ticks) {
    const previous = pauses.at(-2)
    const earliest = previous ? previous.after + previous.ticks : 0
    const earlier = Math.max(earliest, last.after - lead)
    if (earlier >= last.after) return false
    last.after = earlier
  }
  last.ticks += stride
  return true
}

export async function navigateGame(frame: Frame, options: Options) {
  const { timing } = options
  const pauses: Pause[] = []
  const trials: Trial[] = []
  const detours: {
    body: string
    afterTrial: number
    reason: PathPlan['reason']
    distance: number | null
    probeTicks: number
  }[] = []
  const avoid: string[] = []
  let run = await drive(frame, options, pauses)
  if (!timing) return { ...run.result, timing: undefined }
  let simulated = 0
  // Every candidate starts from an independent world and the same prefix.
  // Only the geometric plan can be reused between trials.
  while (true) {
    const { impact, result, lead } = run
    const { ticks, startTick, plan, status, reached } = result
    trials.push({ ticks, ...(impact ? { impact } : {}) })
    simulated += ticks
    function finish(reason: string) {
      return {
        ...result,
        timing: {
          verified: reason === 'verified',
          reason,
          lead,
          simulated,
          pauses,
          trials,
          ...(timing?.reroute ? { detours } : {}),
        },
      }
    }
    if (plan.reason !== 'found') return finish('no-path')
    if (!options.maxTicks) return finish('plan-only')
    if (!impact) {
      if (status === 'lost') return finish('lost')
      return finish(status === 'won' || reached ? 'verified' : 'tick-limit')
    }
    if (trials.length >= timing.attempts) return finish('attempt-limit')
    if (simulated + startTick + options.maxTicks > 240000) return finish('simulation-limit')
    // A delay cannot solve every encounter. Reserve the whole motion
    // envelope for this body, retaining the preceding successful detours.
    if (timing.reroute && detours.length < maxSweeps && !detours.some((d) => d.body === impact.body)) {
      const alternative = await drive(frame, options, [], undefined, [...avoid, impact.body])
      const proposed = alternative.result.plan
      detours.push({
        body: impact.body,
        afterTrial: trials.length,
        reason: proposed.reason,
        distance: proposed.distance,
        probeTicks: proposed.reason === 'found' ? 0 : alternative.result.ticks,
      })
      if (proposed.reason === 'found') {
        avoid.push(impact.body)
        pauses.length = 0
        run = alternative
        continue
      }
      // A gate may span the entire floor over a cycle. Keep the previous
      // spatial route and account for the prefix used to check the detour.
      simulated += alternative.result.ticks
      if (simulated + startTick + options.maxTicks > 240000) return finish('simulation-limit')
    }
    if (!adjustPauses(pauses, impact.body, impact.tick - startTick, lead, timing.stride))
      return finish('unsafe-wait')
    run = await drive(frame, options, pauses, plan)
  }
}
