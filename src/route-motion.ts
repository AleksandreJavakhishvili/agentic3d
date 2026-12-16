import { z } from 'zod'
import { timeWindow } from './animation-clock.js'
import { sampleTrack } from './animation.js'
import { intervalReport, gapAuditShape, glbGapOptions } from './gap-audit.js'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { intervalPacket } from './playback-audit.js'
import { modelBasis } from './shot.js'
import { id } from './id.js'
import { meshPacket } from './mesh-packet.js'
import { optimizeMotion, optimizeMotionShape } from './optimize-motion.js'
import { fixedBatch } from './physics/rigid-runtime.js'
import { evaluate, frameSampler, patch } from './scene.js'
import type { Frame } from './types.js'

const axes = ['+z', '-z', '+y', '-y', '+x', '-x'] as const
type Axis = (typeof axes)[number]
const component = (axis: Axis) => 'xyz'.indexOf(axis[1])
const sign = (axis: Axis) => (axis[0] === '+' ? 1 : -1)
export const routeCheckShape = {
  pairs: gapAuditShape.pairs.element
    .omit({ max: true })
    .extend({ min: z.number().positive() })
    .array()
    .min(1)
    .max(64),
  hz: glbGapOptions.shape.hz,
  maxDepth: glbGapOptions.shape.maxDepth,
  candidates: optimizeMotionShape.candidates,
  maxRefinements: optimizeMotionShape.maxRefinements,
  trajectory: optimizeMotionShape.trajectory,
  support: optimizeMotionShape.support,
}
export const routeMotionShape = {
  root: id.describe('Top-level part with a linear position track. Its descendants move with it.'),
  ...routeCheckShape,
  directions: z
    .array(z.enum(axes))
    .min(1)
    .max(6)
    .refine((a) => new Set(a).size === a.length, 'Duplicate direction')
    .default([...axes]),
  window: timeWindow.optional(),
  maxShiftMm: z.number().positive().max(20000),
  maxOffsetSpeedMmS: z.number().positive().describe('Limit on added translation speed, in mm/s.'),
  paddingMm: z.number().positive().default(0.01),
}
const schema = z.strictObject(routeMotionShape)
type Options = z.output<typeof schema>

// Static rotations and scales make world translation affine between
// successive ancestor keys. Pass those keys directly to the same Rust
// interval solver as GLB playback, without a bake or float32 rounding.
function sourceCheck(
  frame: Frame,
  times: number[],
  names: string[],
  { pairs, maxDepth }: Options,
  module?: WebAssembly.Module,
) {
  const sample = frameSampler(frame)
  const positions = names.map(() => new Float64Array(times.length * 3))
  const chunks: ArrayLike<number>[] = [
    [names.length + 1, 2, pairs.length, maxDepth, 0, times.at(-1)!],
    [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0],
    modelBasis.rotation,
    [1, 0, 0],
    modelBasis.scale,
  ]
  const first = sample(0).model
  for (let i = 0; i < times.length; i++) {
    const model = i ? sample(times[i]).model : first
    for (const [j, name] of names.entries()) {
      const matrix = model.objects[name].matrix
      positions[j].set(matrix.slice(12, 15), 3 * i)
      if (matrix.slice(0, 12).some((v, k) => v !== first.objects[name].matrix[k]))
        throw Error('Routing expects fixed world orientation and scale')
    }
  }
  for (const [j, name] of names.entries()) {
    const rotation = new Quaternion(),
      scale = new Vector3()
    const matrix = new Matrix4().fromArray(first.objects[name].matrix)
    matrix.decompose(new Vector3(), rotation, scale)
    chunks.push(
      [1, 0, 0, 0, 0, 0, 0, times.length, 0],
      times,
      positions[j],
      [1, 0, 0],
      rotation.toArray(),
      [1, 0, 0],
      scale.toArray(),
    )
  }
  const report = intervalReport(
    intervalPacket(chunks, first, names, (name) => names.indexOf(name) + 2, pairs, module),
    pairs,
    maxDepth,
  )
  return { report, first, positions }
}

function prepare(frame: Frame, input: Options, module?: WebAssembly.Module) {
  const { root, pairs, maxShiftMm, maxOffsetSpeedMmS, paddingMm } = input
  const { scene } = frame
  const { animation, parts = {} } = scene
  if (!animation || animation.timing || animation.loop || scene.physics || animation.duration > 60)
    throw Error(
      'Routing requires non-looping authored motion up to 60 seconds without retiming or physics',
    )
  if (!parts?.[root] || parts[root].parent) throw Error('Choose a top-level authored part')
  const target = 'parts.' + root + '.position'
  const track = animation.tracks.find((t) => t.target === target)
  if (!track) throw Error('Missing position track for ' + root)
  const { start, end } = input.window ?? { start: 0, end: animation.duration }
  if (end > animation.duration) throw Error('Routing window exceeds duration')
  const ancestors = new Set<string>()
  const follows = (name: string) => {
    if (!frame.model.objects[name]) throw Error('Missing mesh ' + name)
    let moving = false
    for (let key: string | null | undefined = name; key; key = parts[key].parent) {
      if (!parts[key] || scene.rigs?.[key] || scene.fibers?.[key])
        throw Error('Expected rigid authored part ' + key)
      ancestors.add(key)
      if (key === root) moving = true
    }
    return moving
  }
  for (const p of pairs)
    if (!follows(p.first) || follows(p.second))
      throw Error('Each pair must list a moving part first and an independent obstacle second')
  const knots = new Set([0, start, end, animation.duration])
  for (const t of animation.tracks) {
    const [group, name, field] = t.target.split('.')
    if (group !== 'parts' || !ancestors.has(name)) continue
    if (field !== 'position' || (t.interpolation ?? 'linear') !== 'linear')
      throw Error('Routing requires linear position tracks on selected parts and ancestors')
    for (const key of t.keys) knots.add(key.time)
  }
  const times = [...knots].sort((a, b) => a - b)
  if (times.length > 600 || times.length * pairs.length > 4096)
    throw Error('Too many routing knots or pairs')
  const names = [...new Set(pairs.flatMap((p) => [p.first, p.second]))]
  const { report: before, first: initial, positions } = sourceCheck(frame, times, names, input, module)
  // Only translation varies, so measure every mesh once.
  const batch = meshPacket(initial, names, { kernel: 'mesh_extents_v1', module })
  if (batch.run()) throw Error('Invalid routing geometry')
  const data = new Float64Array(7 + pairs.length + times.length * (1 + 12 * pairs.length))
  data.set([
    times.length,
    pairs.length,
    0,
    maxShiftMm,
    maxOffsetSpeedMmS,
    start,
    end,
    ...pairs.map((p) => p.min + paddingMm),
  ])
  let offset = 7 + pairs.length
  for (const [i, time] of times.entries()) {
    data[offset++] = time
    for (const { first, second } of pairs)
      for (const name of [first, second]) {
        const j = names.indexOf(name)
        const xyz = positions[j]
        for (let k = 0; k < 6; k++) {
          const axis = k % 3
          data[offset++] = batch.packet[j * 8 + k] + (xyz[i * 3 + axis] - xyz[axis])
        }
      }
  }
  const propose = (direction: Axis) => {
    const task = fixedBatch('route_v1', data.length, module)
    const out = task.packet
    out.set(data)
    const axis = component(direction)
    out[2] = (axis + 1) * sign(direction)
    const code = task.run()
    if (code === 1) return
    if (code) throw Error('Invalid routing packet')
    if (out[0] > 1024) return
    let peakMm = 0
    const keys: { time: number; value: [number, number, number] }[] = []
    for (let i = 0; i < out[0]; i++) {
      const time = out[1 + 2 * i]
      const shift = out[2 + 2 * i]
      const v = sampleTrack(track, time)
      if (typeof v === 'number') throw Error('Expected a position track')
      const value: [number, number, number] = [...v]
      value[axis] += sign(direction) * shift
      if (Math.abs(value[axis]) > 10000) return
      peakMm = Math.max(shift, peakMm)
      keys.push({ time, value })
    }
    const tracks = animation.tracks.map((t) => (t === track ? { target, keys } : t))
    if (tracks.reduce((n, t) => n + t.keys.length, 0) > 16384) return
    return {
      direction,
      peakMm,
      knots: keys.map((k) => k.time),
      changes: { animation: { ...animation, tracks } },
    }
  }
  return { before, names, propose }
}

const checks = z.strictObject(routeCheckShape)
export function verifyRoute(
  frame: Frame,
  input: z.output<typeof checks>,
  module?: WebAssembly.Module,
  limb?: string,
) {
  const { pairs, hz, maxDepth, candidates, maxRefinements, trajectory, support } = input
  return optimizeMotion(
    frame,
    {
      selfContact: limb ? { objects: [limb], maxDepth } : undefined,
      gaps: { pairs, hz, maxDepth, continuous: true },
      candidates,
      maxRefinements,
      trajectory,
      support,
    },
    module,
  )
}

export async function routeMotion(
  frame: Frame,
  args: z.input<typeof schema>,
  module?: WebAssembly.Module,
) {
  const input = schema.parse(args)
  const { before, names, propose } = prepare(frame, input, module)
  if (before.passed) {
    const delivery = await verifyRoute(frame, input, module)
    return {
      status: delivery.passed ? 'unchanged' : 'failed',
      before,
      changes: null,
      delivery,
      attempts: [],
    }
  }
  const attempts: { direction: Axis; peakMm?: number; status: string }[] = []
  if (!before.results.some((r) => r.status === 'violation'))
    return { status: 'unresolved', before, changes: null, attempts }
  const plans = []
  for (const direction of input.directions) {
    const plan = propose(direction)
    if (plan) plans.push(plan)
    else attempts.push({ direction, status: 'infeasible' })
  }
  for (const { direction, peakMm, knots, changes } of plans.sort((a, b) => a.peakMm - b.peakMm)) {
    const candidate = evaluate(patch(frame.scene, changes))
    const { report: after } = sourceCheck(candidate, knots, names, input, module)
    if (!after.passed) {
      attempts.push({ direction, peakMm, status: 'source-failed' })
      continue
    }
    const delivery = await verifyRoute(candidate, input, module)
    attempts.push({ direction, peakMm, status: delivery.passed ? 'passed' : 'export-failed' })
    if (delivery.passed)
      return { status: 'corrected', before, after, direction, peakMm, changes, delivery, attempts }
  }
  return { status: 'failed', before, changes: null, attempts }
}
