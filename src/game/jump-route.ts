import { z } from 'zod'
import type { Frame } from '../types.js'
import { maxTicks, totalTicks } from '../recording.js'
import { pathShape } from '../physics/path.js'
import { expandedPhysics } from './prefabs.js'
import { createSession } from './session.js'
import { gameVariant, solverChoices, solverGrid } from './compare.js'
import { type Recording, createRecorder, inputSchema, inputTicks } from './inputs.js'
import { middleOfWidest, windows } from './action-variants.js'
import { navigationShape, steering } from './navigate.js'

export const jumpRouteSchema = z.strictObject({
  ...solverChoices.shape,
  target: pathShape.target,
  via: z
    .array(pathShape.target)
    .max(64)
    .default([])
    .describe('Intermediate XY points in order. Omit for a straight crossing.'),
  inputs: inputSchema
    .default([])
    .describe('Fixed recording prefix. New action presses follow this prefix.'),
  tolerance: navigationShape.tolerance,
  maxTicks: z
    .int()
    .min(1)
    .max(12000)
    .default(600)
    .describe('Movement budget per trial after the prefix.'),
  maxJumps: z.int().min(0).max(8).default(3),
  attempts: z.int().min(1).max(256).default(128).describe('Total trials including the no-jump control.'),
  lookback: z
    .int()
    .min(1)
    .max(128)
    .optional()
    .describe(
      'Search this many ticks before a fall or obstruction. Defaults to one level flight time, capped at 128.',
    ),
})
type Options = z.output<typeof jumpRouteSchema>
type Jump = {
  press: number
  rise: number
  landing?: { tick: number; ground: string; triangle?: number }
}
type Walker = { speed: number; jumpSpeed: number }

async function trial(frame: Frame, o: Options, walker: Walker, presses: number[], tape?: Recording) {
  const playback = tape && inputTicks(tape.inputs)
  const session = await createSession(frame)
  const record = createRecorder()
  const jumps: Jump[] = []
  const available: number[] = []
  try {
    let pressed = false
    for (const input of inputTicks(o.inputs)) {
      if (session.finished) break
      playback?.next() // The prefix is already present in the recording.
      session.step(input)
      record.append(input)
      pressed = !!input.action
    }
    const startTick = record.ticks
    const step = walker.speed * session.dt
    const corner = Math.min(o.tolerance, step * 0.01)
    const steer = steering(step, corner, true)
    const points = [...o.via, o.target]
    let next = 0
    let center = session.playerCenter()
    const distance = () => Math.hypot(points[next][0] - center.x, points[next][1] - center.y)
    let state = session.playerWalk()!
    let best = Infinity
    let failure: number | undefined
    let stalled = 0
    let active: Jump | undefined
    let launchZ = 0
    for (let i = 0; i < o.maxTicks && !session.finished; i++) {
      while (next < points.length - 1 && distance() <= corner) {
        next++
        best = Infinity
      }
      const atTarget = next === points.length - 1 && distance() <= o.tolerance
      if (!playback && atTarget && state.grounded) break
      const tick = record.ticks + 1
      const fixed = playback?.next()
      if (fixed?.done) break
      if (!pressed && (state.grounded || tick === 1)) available.push(tick)
      const axes = atTarget
        ? { x: 0, y: 0 }
        : steer(points[next][0] - center.x, points[next][1] - center.y)
      const input = fixed ? fixed.value : { ...axes, action: presses.includes(tick) }
      const action = !!input.action
      const previous = center
      session.step(input)
      record.append(input)
      pressed = action
      center = session.playerCenter()
      state = session.playerWalk()!
      if (action) {
        available.length = 0
        failure = undefined
        launchZ = previous.z
        active = { press: tick, rise: 0 }
        jumps.push(active)
      }
      if (active) {
        active.rise = Math.max(active.rise, center.z - launchZ)
        if (state.grounded) {
          if (tick > active.press && state.ground)
            active.landing = { tick, ground: state.ground, triangle: state.groundTriangle }
          active = undefined
        }
      }
      if (!state.grounded) {
        stalled = 0
        if (!active) failure ??= tick
        continue
      }
      if (!state.blocked) failure = undefined
      else failure ??= tick
      best = Math.min(best, distance())
      stalled =
        state.blocked && Math.hypot(center.x - previous.x, center.y - previous.y) < 1e-6
          ? stalled + 1
          : 0
      if (!playback && stalled >= 3) break
    }
    const { ticks, status, score } = session.outcome()
    const remaining = Math.hypot(o.target[0] - center.x, o.target[1] - center.y)
    const reached = next === points.length - 1 && remaining <= o.tolerance && state.grounded
    return {
      available,
      failure: failure ?? ticks,
      next,
      best: Math.min(best, state.grounded ? distance() : Infinity),
      success: status === 'won' || (status !== 'lost' && reached),
      result: {
        backend: session.backend,
        dt: session.dt,
        ticks,
        startTick,
        status,
        score,
        position: center.toArray(),
        remaining,
        reached,
        ground: state.ground,
        jumps,
        replay: record.snapshot(),
      },
    }
  } finally {
    session.free()
  }
}

export async function jumpRoute(frame: Frame, request: z.input<typeof jumpRouteSchema>) {
  const o = jumpRouteSchema.parse(request)
  const physics = expandedPhysics(frame.scene)
  const game = frame.scene.game
  if (!physics || !game || !('mode' in game) || game.mode !== 'sandbox')
    throw Error('Expected a sandbox game')
  const body = physics.bodies[game.player]
  if (body?.type !== 'kinematic' || !body.walk?.jumpSpeed)
    throw Error('Expected a walking player with jumpSpeed')
  const walker = body.walk
  const length = totalTicks(o.inputs) + o.maxTicks
  if (length > maxTicks) throw Error('Jump route exceeds recording limit')
  const lookback =
    o.lookback ??
    Math.min(128, Math.max(1, Math.ceil((2 * walker.jumpSpeed) / (-physics.gravity[2] * physics.dt))))
  // Recreate each world from the same prefix. A successful window applies
  // only to that round's already selected presses.
  const presses: number[] = []
  const grid = solverGrid(physics, o).map((settings) => gameVariant(frame, settings))
  const reserve = length * grid.length
  if (reserve > 240000) throw Error('Jump route exceeds 240000 replay ticks')
  let simulated = 0,
    attempts = 0
  async function evaluatePresses(schedule: number[]) {
    attempts++
    const primary = await trial(frame, o, walker, schedule)
    const levels = []
    for (const [index, config] of grid.entries()) {
      // Steering is computed once. Every other world consumes the exact same inputs.
      const check =
        index === 0 ? primary : await trial(config.frame, o, walker, schedule, primary.result.replay)
      const { ticks, status, score, reached, remaining, ground, jumps } = check.result
      simulated += ticks
      const success = primary.result.status === 'won' ? status === 'won' : check.success
      levels.push({
        backend: config.backend,
        substeps: config.substeps,
        ticks,
        status,
        score,
        reached,
        remaining,
        ground,
        jumps,
        success,
      })
    }
    return { ...primary, levels, verified: levels.every((level) => level.success) }
  }
  let run = await evaluatePresses(presses)
  const baseline = {
    ticks: run.result.ticks,
    status: run.result.status,
    remaining: run.result.remaining,
  }
  const rounds: {
    tested: ReturnType<typeof windows>
    successful: ReturnType<typeof windows>
    levels: { backend: string; substeps: number; successful: ReturnType<typeof windows> }[]
    selected: number | null
  }[] = []
  const finish = (reason: string) => ({
    ...run.result,
    search: {
      reason,
      verified: run.verified,
      levels: run.levels,
      attempts,
      simulated,
      lookback,
      baseline,
      rounds,
    },
  })
  while (!run.verified && presses.length < o.maxJumps) {
    const starts = run.available.filter((t) => t <= run.failure && t > run.failure - lookback)
    const candidates = new Map<number, typeof run>()
    let limit: string | undefined
    for (const press of starts.reverse()) {
      if (attempts >= o.attempts) {
        limit = 'attempt-limit'
        break
      }
      if (simulated + reserve > 240000) {
        limit = 'simulation-limit'
        break
      }
      const candidate = await evaluatePresses([...presses, press])
      candidates.set(press, candidate)
    }
    const tested = [...candidates.keys()].reverse()
    const levels = grid.map(({ backend, substeps }, i) => ({
      backend,
      substeps,
      successful: windows(tested.filter((t) => candidates.get(t)!.levels[i].success)),
    }))
    const successful = windows(tested.filter((t) => candidates.get(t)!.verified))
    let selected = middleOfWidest(successful) ?? middleOfWidest(levels[0].successful)
    if (selected === null) {
      // Prefer the furthest grounded progress after landing. Keep this
      // press fixed while probing the next obstacle.
      let best = run
      for (const [t, c] of candidates) {
        if (
          c.result.jumps.at(-1)?.landing &&
          (c.next > best.next || (c.next === best.next && c.best < best.best - 1e-6))
        ) {
          best = c
          selected = t
        }
      }
    }
    rounds.push({ tested: windows(tested), successful, levels, selected })
    if (selected === null) return finish(limit ?? (run.success ? 'variant-mismatch' : 'no-progress'))
    presses.push(selected)
    run = candidates.get(selected)!
    if (limit && !run.verified) return finish(limit)
    if (run.success && !run.verified) return finish('variant-mismatch')
  }
  return finish(run.verified ? 'verified' : run.success ? 'variant-mismatch' : 'jump-limit')
}
