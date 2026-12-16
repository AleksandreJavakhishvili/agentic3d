import { MotionSamplingError } from './clip.js'
import { alignedTick } from './recording.js'
import { rotationTravel } from './animation.js'
import { Quaternion } from 'three'
import { expandedParts, expandedPhysics } from './game/prefabs.js'
import { z } from 'zod'
import { gameFrames } from './game/capture.js'
import { recording } from './game/inputs.js'
import { motionFrames, type TickObserver } from './motion.js'
import type { Scene } from './types.js'

export const sampleShape = {
  maxStep: z
    .number()
    .positive()
    .optional()
    .describe(
      'Insert samples between requested endpoints. Seconds for times, integer ticks for replay. Physics times must align with ticks. At most 600 samples after insertion.',
    ),
  times: z
    .array(z.number().min(0).max(60))
    .min(1)
    .max(600)
    .optional()
    .describe('Increasing seconds, default [0]. Includes rigid body simulation.'),
  replay: recording.extend({ ticks: z.array(z.int().nonnegative()).min(1).max(600) }).optional(),
}
const sampleSchema = z.strictObject(sampleShape)
// Split each interval independently so requested endpoints survive. With a
// simulation clock, distribute whole ticks as evenly as possible.
function refine(input: number[], limit: number, dt?: number) {
  const stride = dt ? Math.floor(limit / dt + 1e-10) : limit
  if (stride < 1 && dt) throw Error('maxStep must span at least one physics tick')
  const grid = dt ? input.map((t) => alignedTick(t, dt)) : input
  const result = [input[0]]
  for (let i = 1; i < input.length; i++) {
    const start = grid[i - 1]
    const width = grid[i] - start
    const count = Math.max(1, Math.ceil(width / stride - 1e-10))
    if (count + result.length > 600) throw Error('maxStep exceeds 600 audit samples')
    for (let j = 1; j < count; j++) {
      const offset = (width * j) / count
      result.push(dt ? (start + Math.round(offset)) * dt : start + offset)
    }
    result.push(input[i])
  }
  return result
}

export function auditFrames(
  scene: Scene,
  { times, replay, maxStep }: z.output<typeof sampleSchema>,
  rotating: string[] = [],
) {
  if (times && replay) throw Error('Choose times or replay ticks')
  const input = replay?.ticks ?? times ?? [0]
  if (replay && maxStep && !Number.isSafeInteger(maxStep))
    throw Error('Replay maxStep requires whole ticks')
  const samples = maxStep ? refine(input, maxStep, replay ? 1 : scene.physics?.dt) : input
  if (samples.some((v, i) => i > 0 && v <= samples[i - 1]))
    throw Error('Samples must be strictly increasing')
  const observe = rotationObserver(scene, rotating, samples, Boolean(replay))
  const frames = replay
    ? gameFrames(scene, { inputs: replay.inputs }, samples, observe)
    : motionFrames(scene, samples, observe)
  const axis = replay ? 'tick' : 'seconds'
  return { frames, axis, samples }
}

// Accumulate authored travel and simulated body turns between observations.
// The game renderer uses simulation transforms and only animates the stage.
export function rotationObserver(
  scene: Scene,
  names: string[],
  times: number[],
  replay: boolean,
): TickObserver | undefined {
  if (!names.length) return
  const animation = replay ? undefined : scene.animation
  const { parts, targets } = expandedParts(scene)
  const bodies = expandedPhysics(scene)?.bodies
  const travel = new Map(
    animation?.tracks
      .filter((t) => t.target.endsWith('.rotation'))
      .map((t) => [t.target, times.map(rotationTravel(animation, t))] as const),
  )
  const watches: TickObserver[] = []
  for (const name of names) {
    const tracks: number[][] = []
    const seen = new Set<string>()
    let body: string | undefined
    for (let id: string | null | undefined = name; id; id = parts[id]?.parent) {
      if (seen.has(id)) throw Error('Cyclic parent chain for ' + name)
      seen.add(id)
      if (bodies && Object.hasOwn(bodies, id)) body ??= id
      const { part, placement } = targets(id)
      for (const target of [part, placement]) {
        const values = target && travel.get(target + '.rotation')
        if (values) tracks.push(values)
      }
    }
    function check(i: number, radians: number) {
      if (!Number.isFinite(radians) || radians >= Math.PI - 1e-7)
        throw new MotionSamplingError(
          'Possible half-turn or more for ' +
            name +
            ' between ' +
            times[i - 1] +
            ' and ' +
            times[i] +
            (replay ? ' ticks' : ' seconds') +
            '. Reduce maxStep or add samples',
        )
    }
    const bounds = times.map((_, i) =>
      i ? (tracks.reduce((sum, v) => sum + (v[i] - v[i - 1]), 0) * Math.PI) / 180 : 0,
    )
    bounds.forEach((v, i) => check(i, v))
    if (!body || bodies![body].type === 'fixed') continue
    const root = body
    const dynamic = bodies![root].type === 'dynamic'
    const ticks = replay ? times : times.map((t) => alignedTick(t, scene.physics!.dt))
    const previous = new Quaternion(),
      current = new Quaternion()
    let i = 1,
      turn = 0
    watches.push((tick, world) => {
      if (tick < ticks[0] || i >= ticks.length) return
      const state = world.motion(root)
      if (dynamic && Math.hypot(...state.spinRadS) * world.dt >= Math.PI - 1e-7)
        throw Error(
          'Possible half-turn within one physics tick for ' +
            name +
            ' at tick ' +
            tick +
            '. Reduce the physics timestep',
        )
      current.fromArray(state.orientation).normalize()
      if (tick > ticks[0]) {
        turn += previous.angleTo(current)
        // A kinematic root already follows the authored tracks.
        check(i, turn + (dynamic ? bounds[i] : 0))
        if (tick === ticks[i]) {
          i++
          turn = 0
        }
      }
      previous.copy(current)
    })
  }
  if (watches.length)
    return (tick, world) => {
      for (const watch of watches) watch(tick, world)
    }
}
