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
  timing: z
    .strictObject({
      stride: navigationShape.timing.unwrap().shape.stride,
      maxWait: z
        .int()
        .min(1)
        .max(600)
        .default(60)
        .describe('Maximum idle ticks before each jump, within maxTicks.'),
    })
    .optional()
    .describe('Retry takeoffs after a pause, for example to meet a moving platform.'),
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
type Takeoff = { press: number; wait: number }
type Jump = {
  press: number
  rise: number
  landing?: { tick: number; ground: string; triangle?: number }
}
type Walker = { speed: number; jumpSpeed: number }

async function trial(frame: Frame, o: Options, walker: Walker, presses: Takeoff[], tape?: Recording) {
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
      const waiting = presses.some(({ press, wait }) => tick >= press - wait && tick < press)
      const axes =
        atTarget || waiting
          ? { x: 0, y: 0 }
          : steer(points[next][0] - center.x, points[next][1] - center.y)
      const input = fixed
        ? fixed.value
        : { ...axes, action: presses.some(({ press }) => press === tick) }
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
      if (!playback && !waiting && stalled >= 3) break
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
  const grid = solverGrid(physics, o).map((settings) => gameVariant(frame, settings))
  const reserve = length * grid.length
  if (reserve > 240000) throw Error('Jump route exceeds 240000 replay ticks')
  let simulated = 0,
    attempts = 0
  async function evaluatePresses(schedule: Takeoff[]) {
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
  const control = await evaluatePresses([])
  const baseline = {
    ticks: control.result.ticks,
    status: control.result.status,
    remaining: control.result.remaining,
  }
  type Round = {
    wait: number
    tested: ReturnType<typeof windows>
    successful: ReturnType<typeof windows>
    levels: { backend: string; substeps: number; successful: ReturnType<typeof windows> }[]
    selected: number | null
  }
  type Branch = { run: typeof control; rounds: Round[] }
  function advances(a: typeof control, b: typeof control) {
    return a.next > b.next || (a.next === b.next && a.best < b.best - 1e-6)
  }

  let best: Branch = { run: control, rounds: [] }
  let limit: string | undefined
  let backtracks = 0
  // Keep alternative landed prefixes. Every expansion uses the same global
  // budgets, even when a later obstacle forces a different first takeoff.
  async function explore(branch: Branch, presses: Takeoff[]): Promise<void> {
    const { run } = branch
    if (run.verified || presses.length >= o.maxJumps) return
    const starts = run.available.filter((t) => t <= run.failure && t > run.failure - lookback)
    if (!starts.length) return
    const stride = o.timing?.stride ?? 1
    const maxWait = Math.min(o.timing?.maxWait ?? 0, run.result.startTick + o.maxTicks - starts[0])
    for (let wait = 0; wait <= maxWait; wait += stride) {
      await probe(branch, presses, starts, wait)
      if (best.run.verified || limit) return
    }
  }
  async function probe(
    branch: Branch,
    presses: Takeoff[],
    starts: number[],
    wait: number,
  ): Promise<void> {
    const { run, rounds } = branch
    const candidates = new Map<number, typeof run>()
    for (const start of starts.toReversed()) {
      const press = start + wait
      if (press > run.result.startTick + o.maxTicks) continue
      if (attempts >= o.attempts) {
        limit = 'attempt-limit'
        break
      }
      if (simulated + reserve > 240000) {
        limit = 'simulation-limit'
        break
      }
      const candidate = await evaluatePresses([...presses, { press, wait }])
      candidates.set(press, candidate)
    }
    const tested = [...candidates.keys()].reverse()
    const levels = grid.map(({ backend, substeps }, i) => ({
      backend,
      substeps,
      successful: windows(tested.filter((t) => candidates.get(t)!.levels[i].success)),
    }))
    const successful = windows(tested.filter((t) => candidates.get(t)!.verified))

    const round = { wait, tested: windows(tested), successful, levels }
    const extend = (selected: number): Branch => ({
      run: candidates.get(selected)!,
      rounds: [...rounds, { ...round, selected }],
    })
    const winner = middleOfWidest(successful)
    if (winner !== null) {
      best = extend(winner)
      return
    }
    const mismatch = middleOfWidest(levels[0].successful)
    if (mismatch !== null && !best.run.success) best = extend(mismatch)
    const options = [...candidates]
      .filter(
        ([, candidate]) =>
          !candidate.success && candidate.result.jumps.at(-1)?.landing && advances(candidate, run),
      )
      .sort(([, a], [, b]) => b.next - a.next || a.best - b.best)
    if (!options.length && best === branch)
      best = { run, rounds: [...rounds, { ...round, selected: null }] }
    for (const [index, [press]] of options.entries()) {
      const child = extend(press)
      if (!best.run.success && advances(child.run, best.run)) best = child
      if (limit || presses.length + 1 >= o.maxJumps) break
      if (index > 0) backtracks++
      await explore(child, [...presses, { press, wait }])
      if (best.run.verified || limit) return
    }
  }
  await explore(best, [])
  const { run, rounds } = best
  const reason = run.verified
    ? 'verified'
    : (limit ??
      (run.success
        ? 'variant-mismatch'
        : run.result.jumps.length >= o.maxJumps
          ? 'jump-limit'
          : 'no-progress'))
  return {
    ...run.result,
    search: {
      reason,
      verified: run.verified,
      levels: run.levels,
      attempts,
      simulated,
      backtracks,
      lookback,
      baseline,
      rounds,
    },
  }
}
