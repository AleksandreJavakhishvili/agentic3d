import { playbackTime } from './animation-clock.js'
import { rotationObserver } from './audit-frames.js'
import { z } from 'zod'
import { deforms, sampleTimes } from './clip.js'
import { id } from './id.js'
import { sha256 } from './digest.js'
import { fixedBatch } from './physics/rigid-runtime.js'
import { playbackFrames } from './playback-audit.js'
import { bakeSchema, bakeSettings } from './glb-motion.js'
import { captureShape, timeline } from './timeline.js'
import type { Frame } from './types.js'

export const trajectoryShape = {
  objects: z
    .array(id)
    .min(1)
    .max(128)
    .refine((ids) => new Set(ids).size === ids.length, 'Select distinct objects'),
  pinDepth: z
    .int()
    .min(0)
    .max(20)
    .optional()
    .describe('Subdivision limit for continuous GLB pin checks. Defaults to 14.'),
  pins: z
    .array(
      z.strictObject({
        object: id,
        vertex: z.number().int().nonnegative(),
        start: z.number().nonnegative(),
        end: z.number().positive(),
        anchorMm: z.tuple([z.number(), z.number(), z.number()]).optional(),
        toleranceMm: z.number().nonnegative().optional(),
        minRiseMm: z
          .number()
          .positive()
          .optional()
          .describe(
            'Swing check instead of stationary contact. Reach this height above the anchor and never dip below it, within tolerance. Horizontal travel is free.',
          ),
      }),
    )
    .max(256)
    .optional()
    .describe(
      'Hold a zero-based vertex at a world point in mm (Z up) during an inclusive interval in seconds. Defaults to its source position at start and the trajectory tolerance.',
    ),
  hz: z
    .number()
    .positive()
    .max(1000)
    .default(120)
    .describe('Source samples per second. Authored key times and clip endpoints are included.'),
  toleranceMm: z.number().nonnegative().default(0.5),
}
const options = z.strictObject({
  ...captureShape,
  ...trajectoryShape,
  duration: bakeSchema.shape.duration,
})

// Prepare once so every candidate is judged against the same source poses.
export async function prepareTrajectory(frame: Frame, input: z.input<typeof options>) {
  const {
    objects,
    pins = [],
    pinDepth = 14,
    hz,
    toleranceMm,
    duration,
    ...capture
  } = options.parse(input)
  const { scene } = frame
  const end = bakeSettings(scene, { duration }, capture).duration
  const grid = new Set(sampleTimes(end, hz))
  for (const pin of pins) {
    if (!objects.includes(pin.object)) throw Error('Select pinned object: ' + pin.object)
    if (pin.start >= pin.end || pin.end > end) throw Error('Invalid pin interval: ' + pin.object)
    grid.add(pin.start)
    grid.add(pin.end)
    grid.add((pin.start + pin.end) / 2)
  }
  const animation = scene.animation
  if (animation && !capture.replay) {
    if (animation.loop && end / animation.duration > 4096) throw Error('Trajectory exceeds 4096 cycles')
    const keys = new Set(
      animation.tracks.flatMap((t) => t.keys.map((k) => playbackTime(animation!, k.time))),
    )
    for (let cycle = 0; cycle * animation.duration < end; cycle++) {
      const offset = cycle * animation.duration
      for (const key of keys) {
        const time = offset + key
        if (time < end) grid.add(time)
        if (grid.size > 4096) throw Error('Trajectory exceeds 4096 samples')
      }
      if (!animation.loop) break
    }
  }
  const times = [...grid].sort((a, b) => a - b)
  if (times.length > 4096 || times.length * objects.length > 76800)
    throw Error('Too many source comparison poses')
  let remaining = 64_000_000
  let dynamicBudget = 2_000_000
  const sources = objects.map((name) => {
    if (!Object.hasOwn(frame.model.objects, name))
      throw Error('Expected a visible rigid or deforming source mesh: ' + name)
    const mesh = frame.model.objects[name].mesh
    const positions = frame.model.meshes[mesh].positions
    remaining -= (positions.length / 3) * times.length
    if (remaining < 0) throw Error('Trajectory exceeds 64 million vertex samples')
    const dynamic = deforms(scene, name)
    if (dynamic) dynamicBudget -= (positions.length / 3) * times.length
    if (dynamicBudget < 0) throw Error('Trajectory exceeds two million deforming vertex samples')
    const sampled = dynamic ? new Float64Array(positions.length * times.length) : null
    const constraints = pins.filter((pin) => pin.object === name).sort((a, b) => a.vertex - b.vertex)
    for (const pin of constraints)
      if (pin.vertex >= positions.length / 3) throw Error('Invalid pin vertex: ' + name)
    return { name, mesh, positions, sampled, constraints, matrices: new Float64Array(times.length * 16) }
  })
  if (!scene.physics) rotationObserver(scene, objects, times, false)
  let index = 0
  for await (const { model } of timeline(scene, capture).frames(times)) {
    for (const { name, mesh, positions, sampled, matrices } of sources) {
      const obj = model.objects[name]
      if (!obj || obj.mesh !== mesh) throw Error('Source mesh hidden or replaced: ' + name)
      if (sampled) {
        const pose = model.meshes[mesh].positions
        if (pose.length !== positions.length) throw Error('Source vertex count changed: ' + name)
        sampled.set(pose, index * positions.length)
      }
      matrices.set(obj.matrix, index * 16)
    }
    index++
  }
  if (index !== times.length) throw Error('Incomplete source trajectory')
  return async (bytes: Uint8Array, module?: WebAssembly.Module) => {
    const clip = await playbackFrames(
      bytes,
      new Set(objects),
      times,
      module,
      new Set(objects),
      'trajectory',
    )
    const poses = [...clip.frames]
    const measurement = (packet: Float64Array, offset: number, limit: number, minRiseMm?: number) => {
      const [driftMm, index, slideMm, riseMm, dropMm, rise, drop] = packet.subarray(offset, offset + 7)
      return {
        driftMm,
        worstTime: times[index],
        riseTime: times[rise],
        dropTime: times[drop],
        slideMm,
        riseMm,
        dropMm,
        passed:
          minRiseMm === undefined ? driftMm <= limit : dropMm <= limit && riseMm + limit >= minRiseMm,
      }
    }
    const rules = sources.flatMap(({ name, positions, sampled, matrices, constraints }) =>
      constraints.map((pin) => {
        const step = times.indexOf(pin.start)
        const offset = (sampled ? step * positions.length : 0) + 3 * pin.vertex
        return {
          object: name,
          data: [
            pin.vertex,
            pin.start,
            pin.end === end ? clip.duration : Math.min(pin.end, clip.duration),
            pin.toleranceMm ?? toleranceMm,
            Number(pin.minRiseMm !== undefined),
            Number(!!pin.anchorMm),
            ...(pin.anchorMm ?? (sampled ?? positions).slice(offset, offset + 3)),
            ...matrices.subarray(step * 16, step * 16 + 16),
          ],
        }
      }),
    )
    const intervals = rules.length ? clip.pinIntervals(rules, pinDepth) : []
    const contacts = []
    const results = []
    for (const { name, positions, sampled, matrices, constraints } of sources) {
      const delivered = poses[0].model
      const points = delivered.meshes[delivered.objects[name].mesh].positions
      if (points.length !== positions.length) throw Error('Vertex count changed: ' + name)
      const offset = 3 + 2 * positions.length
      const morph = clip.morphs.get(name)
      const suffix: ArrayLike<number>[] = []
      if (sampled || morph || constraints.length)
        suffix.push([Number(!!sampled), morph?.targets.length ?? 0])
      if (sampled) suffix.push(sampled.subarray(positions.length))
      if (morph)
        suffix.push(
          times,
          ...morph.targets,
          [morph.times.length, Number(morph.step)],
          morph.times,
          morph.values,
        )
      for (const pin of constraints)
        suffix.push([
          pin.vertex,
          times.indexOf(pin.start),
          times.indexOf(pin.end),
          Number(!!pin.anchorMm),
          ...(pin.anchorMm ?? [0, 0, 0]),
          ...Array(7).fill(0),
        ])
      let cursor = offset + times.length * 32
      const task = fixedBatch(
        'trajectory_v2',
        suffix.reduce((size, chunk) => size + chunk.length, cursor),
        module,
      )
      for (const chunk of suffix) {
        task.packet.set(chunk, cursor)
        cursor += chunk.length
      }
      task.packet.set([positions.length / 3, times.length, toleranceMm])
      task.packet.set(sampled?.subarray(0, positions.length) ?? positions, 3)
      task.packet.set(points, 3 + positions.length)
      for (const [i, { model }] of poses.entries()) {
        task.packet.set(matrices.subarray(i * 16, i * 16 + 16), offset + i * 32)
        task.packet.set(model.objects[name].matrix, offset + i * 32 + 16)
      }
      if (task.run()) throw Error('Invalid trajectory packet: ' + name)
      const [maxErrorMm, worst, vertex, failures, first] = task.packet
      for (const [i, pin] of constraints.entries()) {
        const limit = pin.toleranceMm ?? toleranceMm
        const source = measurement(task.packet, 5 + i * 14, limit, pin.minRiseMm)
        const delivered = measurement(task.packet, 12 + i * 14, limit, pin.minRiseMm)
        const continuous: (typeof intervals)[number] = intervals[contacts.length]
        contacts.push({
          continuous,
          ...pin,
          toleranceMm: limit,
          source,
          delivered,
          passed: source.passed && delivered.passed && continuous.status === 'clear',
        })
      }
      results.push({
        object: name,
        maxErrorMm,
        worstTime: times[worst],
        vertex,
        failures,
        firstFailure: failures ? times[first] : null,
      })
    }
    return {
      sha256: sha256(bytes),
      sampleCount: times.length,
      toleranceMm,
      passed: results.every((r) => !r.failures) && contacts.every((c) => c.passed),
      contacts,
      results,
    }
  }
}

export async function auditGlbTrajectory(
  frame: Frame,
  bytes: Uint8Array,
  input: z.input<typeof options>,
  module?: WebAssembly.Module,
) {
  return (await prepareTrajectory(frame, input))(bytes, module)
}
