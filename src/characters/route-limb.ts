import { z } from 'zod'
import { poseSampler } from '../animated-pose.js'
import { rigSampler } from '../animation.js'
import { timeWindow } from '../animation-clock.js'
import { sampleTimes } from '../clip.js'
import { auditGaps } from '../gap-audit.js'
import { id } from '../id.js'
import { fixedBatch } from '../physics/rigid-runtime.js'
import { routeCheckShape, verifyRoute } from '../route-motion.js'
import { evaluate, patch } from '../scene.js'
import { trajectoryShape } from '../trajectory.js'
import type { Frame } from '../types.js'
import { auditSkin } from './audit.js'
import { checkChain } from './ik.js'
import type { P } from './sculpt.js'

export const routeLimbShape = {
  ...routeCheckShape,
  name: id.describe('World-target two-bone rig to steer using the local bend pole.'),
  window: timeWindow.optional(),
  poleHz: trajectoryShape.hz
    .unwrap()
    .optional()
    .describe('Bend control rate in Hz. Defaults to the lower of 24 and trajectory.hz.'),
  anglesDeg: z
    .array(
      z
        .number()
        .min(-180)
        .max(180)
        .refine((x) => x !== 0),
    )
    .min(1)
    .max(16)
    .refine((a) => new Set(a).size === a.length, 'Duplicate swivel angle')
    .default([15, -15, 30, -30, 45, -45, 60, -60, 90, -90])
    .describe('Signed peak swivels around the root-to-target axis, tried by increasing magnitude.'),
  trajectory: z.strictObject({ ...trajectoryShape, pins: trajectoryShape.pins.unwrap().min(1) }),
}
const schema = z.strictObject(routeLimbShape)
type Options = z.output<typeof schema>

function prepare(frame: Frame, input: Options, module?: WebAssembly.Module) {
  const { name, trajectory, pairs } = input
  const { scene } = frame
  const rig = scene.rigs?.[name]
  const animation = scene.animation
  if (!rig || rig.targetSpace !== 'world') throw Error('Choose a world-target rig')
  if (!animation || animation.timing || animation.loop || scene.physics || animation.duration > 60)
    throw Error(
      'Limb routing requires non-looping authored animation up to 60 seconds without retiming or simulation',
    )
  const { start, end } = input.window ?? { start: 0, end: animation.duration }
  if (end > animation.duration) throw Error('Swivel window exceeds duration')
  if (
    !trajectory.objects.includes(name) ||
    !trajectory.pins.some(
      (p) =>
        p.object === name && p.anchorMm && p.minRiseMm === undefined && p.start <= start && p.end >= end,
    )
  )
    throw Error(
      'Select the limb and pin at least one vertex to a world anchor throughout the swivel window',
    )
  if (!pairs.some((p) => p.first === name || p.second === name))
    throw Error('Check at least one obstacle against the selected limb')
  const target = 'rigs.' + name + '.pole'
  const existing = animation.tracks.find((t) => t.target === target)
  if (existing && (existing.interpolation ?? 'linear') !== 'linear')
    throw Error('An existing pole track must be linear')
  const controlGrid = new Set([start, (start + end) / 2, end])
  for (const time of sampleTimes(animation.duration, input.poleHz ?? Math.min(24, trajectory.hz)))
    if (time > start && time < end) controlGrid.add(time)
  for (const key of existing?.keys ?? []) controlGrid.add(key.time)
  const controls = [...controlGrid].sort((a, b) => a - b)
  const grid = new Set([...sampleTimes(animation.duration, trajectory.hz), ...controls])
  for (const t of animation.tracks) for (const key of t.keys) grid.add(key.time)
  for (const p of trajectory.pins) {
    if (!trajectory.objects.includes(p.object) || p.start >= p.end || p.end > animation.duration)
      throw Error('Invalid pin selection or interval')
    grid.add(p.start)
    grid.add(p.end)
  }
  const times = [...grid].sort((a, b) => a - b)
  if (times.length > 600 || times.length * pairs.length > 4096)
    throw Error('Reduce source rate or pairs to fit 600 poses and 4096 gap measurements')
  if (
    (!existing && animation.tracks.length === 256) ||
    animation.tracks.reduce((n, t) => n + (t === existing ? 0 : t.keys.length), controls.length) > 16384
  )
    throw Error('Insufficient track or key capacity for swivel')
  const transform = poseSampler(scene, new Set())(name)
  const sample = rigSampler(scene)
  const source = new Float64Array(8 + 23 * controls.length)
  source.set([0, start, end, ...rig.root])
  for (const [i, time] of controls.entries()) {
    const pose = sample(time).rigs?.[name] ?? rig
    source.set([time, ...pose.target, ...pose.pole, ...transform.at(time).elements], 8 + 23 * i)
  }
  const batch = fixedBatch('swivel_v1', source.length, module)
  const propose = (degrees: number, first: number, last: number) => {
    source.set([first, last], 6)
    batch.packet.set(source)
    batch.packet[0] = degrees
    checkChain(batch.run())
    const keys = controls.map((time, i) => {
      const j = 12 + 23 * i
      const value: P = [batch.packet[j], batch.packet[j + 1], batch.packet[j + 2]]
      return { time, value }
    })
    if (keys.some((k) => k.value.some((v) => Math.abs(v) > 10000))) return
    const track = { target, keys }
    const tracks = existing
      ? animation.tracks.map((t) => (t === existing ? track : t))
      : [...animation.tracks, track]
    return { animation: { ...animation, tracks } }
  }
  return { times, propose, start, end }
}

export async function routeLimb(
  frame: Frame,
  args: z.input<typeof schema>,
  module?: WebAssembly.Module,
) {
  const input = schema.parse(args)
  const { name, pairs, anglesDeg } = input
  const { times, propose, start, end } = prepare(frame, input, module)
  const check = (f: Frame) => auditGaps(f.scene, { pairs, times }, module)
  const before = await check(frame)
  const attempts: { degrees: number; status: string; sample?: number }[] = []
  let lastExport: Awaited<ReturnType<typeof verifyRoute>> | undefined
  const first = Math.min(...before.results.map((r) => r.firstFailure?.sample ?? Infinity))
  const last = Math.max(...before.results.map((r) => r.lastFailure?.sample ?? -Infinity))
  if (first <= start || last >= end) return { status: 'locked', before, changes: null, attempts }
  const angles = before.passed ? [0] : anglesDeg.sort((a, b) => Math.abs(a) - Math.abs(b))
  for (const degrees of angles) {
    const changes = degrees ? propose(degrees, first, last) : null
    if (degrees && !changes) {
      attempts.push({ degrees, status: 'pole-limit' })
      continue
    }
    const candidate = changes ? evaluate(patch(frame.scene, changes)) : frame
    const after = changes ? await check(candidate) : before
    if (!after.passed) {
      attempts.push({
        degrees,
        status: 'clearance',
        sample: after.results.find((r) => r.firstFailure)?.firstFailure?.sample,
      })
      continue
    }
    const skin = (await auditSkin(candidate, { name, times, selfContact: true }, module)).results[0]
    if (skin.nonpositive || skin.selfContact?.failedSamples) {
      attempts.push({
        degrees,
        status: 'deformation',
        sample: skin.selfContact?.firstFailure?.time ?? skin.worstTime,
      })
      continue
    }
    const delivery = await verifyRoute(candidate, input, module, name)
    lastExport = delivery
    attempts.push({ degrees, status: delivery.passed ? 'passed' : 'export-failed' })
    if (delivery.passed)
      return {
        status: changes ? 'corrected' : 'unchanged',
        degrees,
        before,
        after,
        skin,
        attempts,
        changes,
        delivery,
      }
  }
  return {
    status: 'failed',
    before,
    changes: null,
    attempts,
    ...(lastExport && { delivery: lastExport }),
  }
}
