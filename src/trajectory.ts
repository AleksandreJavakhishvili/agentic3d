import { playbackTime, sourceTime } from './animation-clock.js'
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
  kinematics: z
    .strictObject({
      loop: z
        .strictObject({
          maxGapMm: z.number().nonnegative(),
          maxVelocityJumpMmS: z.number().nonnegative(),
        })
        .optional()
        .describe(
          'Compare the entire clip end to its start, including the instant before reset. Apply both limits to source and delivery.',
        ),
      maxSpeedMmS: z.number().nonnegative().optional(),
      maxAccelerationMmS2: z.number().nonnegative().optional(),
      maxVelocityErrorMmS: z.number().nonnegative().optional(),
      maxAccelerationErrorMmS2: z.number().nonnegative().optional(),
    })
    .optional()
    .describe(
      'Measure world vertex speed and acceleration at uniform intervals. Absolute limits apply to source and playback. Error limits compare vectors.',
    ),
  pinSubdivisions: z
    .int()
    .min(2)
    .max(32)
    .optional()
    .describe(
      'Split each authored key span inside a pin window into this many pieces before evaluating the animation clock. Defaults to 4.',
    ),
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

// Positive finite clip times only. One representable instant before
// playback wraps exposes a final STEP or an authored loop reset.
function beforeEnd(end: number) {
  const value = new Float64Array([end])
  const bits = new BigUint64Array(value.buffer)
  bits[0] -= 1n
  return value[0]
}

function comparisonTimes(scene: Frame['scene'], end: number, settings: z.output<typeof options>) {
  const { objects, pins = [], pinSubdivisions = 4, hz, ...capture } = settings
  // Use equal intervals for differences, including the final interval.
  const steps = Math.max(2, Math.ceil(end * hz))
  const uniform = settings.kinematics
    ? Array.from({ length: steps + 1 }, (_, i) => (i === steps ? end : end * (i / steps)))
    : undefined
  const grid = new Set(uniform ?? sampleTimes(end, hz))
  if (uniform && settings.kinematics?.loop) {
    uniform[steps] = beforeEnd(end)
    grid.add(uniform[steps])
  }
  for (const pin of pins) {
    if (!objects.includes(pin.object)) throw Error('Select pinned object: ' + pin.object)
    if (pin.start >= pin.end || pin.end > end) throw Error('Invalid pin interval: ' + pin.object)
    grid.add(pin.start)
    grid.add(pin.end)
    grid.add((pin.start + pin.end) / 2)
  }
  const windows = [...new Map(pins.map((p) => [p.start + '/' + p.end, p])).values()]
  function add(time: number) {
    if (time >= 0 && time < end) grid.add(time)
    if (grid.size > 4096) throw Error('Trajectory exceeds 4096 samples')
  }
  // Generated times can differ from a regular sample by one rounding
  // error. Keep exact authored keys and contact boundaries unchanged.
  function probe(time: number) {
    const regular = uniform?.[Math.round((time / end) * steps)] ?? Math.round(time * hz) / hz
    if (grid.has(regular) && Math.abs(time - regular) <= 4 * Number.EPSILON * Math.max(1, time)) return
    add(time)
  }
  const animation = scene.animation
  if (animation && !capture.replay) {
    if (animation.loop && end / animation.duration > 4096) throw Error('Trajectory exceeds 4096 cycles')
    const keys = new Set(animation.tracks.flatMap((t) => t.keys.map((k) => k.time)))
    const ordered = [...keys].sort((a, b) => a - b)
    for (let cycle = 0; cycle * animation.duration < end; cycle++) {
      const offset = cycle * animation.duration
      for (const key of ordered) add(offset + playbackTime(animation, key))
      // A moving parent can rotate a vertex around a stationary anchor
      // between two matching keys. Probe independently of GLB bake times.
      for (const pin of windows) {
        const start = Math.max(pin.start, offset)
        const finish = Math.min(pin.end, offset + animation.duration)
        if (start >= finish) continue
        add(start)
        add(finish)
        const first = sourceTime(animation, start - offset)
        const last = sourceTime(animation, finish - offset)
        const cuts = [first, ...ordered.filter((k) => k > first && k < last), last]
        for (let i = 1; i < cuts.length; i++) {
          const a = cuts[i - 1],
            b = cuts[i]
          for (let j = 1; j < pinSubdivisions; j++) {
            const time = offset + playbackTime(animation, a + ((b - a) * j) / pinSubdivisions)
            if (time > start && time < finish) probe(time)
          }
        }
      }
      if (!animation.loop) break
    }
  }
  // A recorded or simulated contact can change for a single physics tick.
  // Include the tick instants even if hz and the bake both skip them.
  if (scene.physics && windows.length) {
    const dt = scene.physics.dt
    const limit = capture.simulation || capture.replay ? timeline(scene, capture).duration : end
    for (const { start, end: stop } of windows) {
      const last = Math.floor(Math.min(stop, limit) / dt)
      for (let tick = Math.ceil(start / dt); tick <= last; tick++) probe(tick * dt)
    }
  }
  const times = [...grid].sort((a, b) => a - b)
  if (times.length > 4096 || times.length * objects.length > 76800)
    throw Error('Too many source comparison poses')
  const indices = new Map(times.map((t, i) => [t, i]))
  return { times, uniformIndices: uniform?.map((time) => indices.get(time)!) }
}

type Limits = NonNullable<z.output<typeof options>['kinematics']>
function readRates(
  packet: Float64Array,
  offset: number,
  times: number[],
  indices: number[],
  limits: Limits,
) {
  function peak(index: number, limit?: number) {
    const at = offset + 3 * index
    const [value, step, vertex] = packet.subarray(at, at + 3)
    return { value, time: times[step], vertex, passed: limit === undefined || value <= limit }
  }
  function measure(index: number, maximum?: number, errorLimit?: number) {
    const source = peak(index, maximum)
    const delivered = peak(index + 1, maximum)
    const error = peak(index + 2, errorLimit)
    return { source, delivered, error, passed: source.passed && delivered.passed && error.passed }
  }
  const velocityMmS = measure(0, limits.maxSpeedMmS, limits.maxVelocityErrorMmS)
  const accelerationMmS2 = measure(3, limits.maxAccelerationMmS2, limits.maxAccelerationErrorMmS2)
  const loop = limits.loop && {
    gapMm: measure(6, limits.loop.maxGapMm),
    velocityJumpMmS: measure(9, limits.loop.maxVelocityJumpMmS),
  }
  return {
    ...(loop && { loop }),
    passed:
      velocityMmS.passed &&
      accelerationMmS2.passed &&
      (!loop || (loop.gapMm.passed && loop.velocityJumpMmS.passed)),
    hz: (indices.length - 1) / times.at(-1)!,
    velocityMmS,
    accelerationMmS2,
  }
}

// Prepare once so every candidate is judged against the same source poses.
export async function prepareTrajectory(frame: Frame, input: z.input<typeof options>) {
  const settings = options.parse(input)
  const { objects, pins = [], pinDepth = 14, toleranceMm, duration, replay, simulation } = settings
  const capture = { replay, simulation }
  const { scene } = frame
  const end = bakeSettings(scene, { duration }, capture).duration
  const { times, uniformIndices } = comparisonTimes(scene, end, settings)
  const header = uniformIndices ? [end, uniformIndices.length, ...uniformIndices] : []
  let remaining = 64_000_000
  let dynamicBudget = 2_000_000
  const sources = objects.map((name) => {
    if (!Object.hasOwn(frame.model.objects, name))
      throw Error('Expected a visible rigid or deforming source mesh: ' + name)
    const mesh = frame.model.objects[name].mesh
    const positions = frame.model.meshes[mesh].positions
    if (uniformIndices && positions.length > 3_000_000)
      throw Error('Kinematics supports up to one million vertices per object')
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
  type Source = (typeof sources)[number]
  function sourcePose(model: Frame['model'], source: Source) {
    const { name, mesh } = source
    const obj = model.objects[name]
    if (!obj || obj.mesh !== mesh) throw Error('Source mesh hidden or replaced: ' + name)
    const positions = model.meshes[mesh].positions
    if (positions.length !== source.positions.length) throw Error('Source vertex count changed: ' + name)
    return { positions, matrix: obj.matrix }
  }
  function cachedVertex(source: Source, step: number, vertex: number) {
    const { sampled, positions, matrices } = source
    const start = (sampled ? step * positions.length : 0) + 3 * vertex
    return {
      point: (sampled ?? positions).slice(start, start + 3),
      matrix: matrices.subarray(step * 16, step * 16 + 16),
    }
  }
  let index = 0
  for await (const { model } of timeline(scene, capture).frames(times)) {
    for (const source of sources) {
      const { positions, matrix } = sourcePose(model, source)
      source.sampled?.set(positions, index * positions.length)
      source.matrices.set(matrix, index * 16)
    }
    index++
  }
  if (index !== times.length) throw Error('Incomplete source trajectory')
  const encodedEnd = Math.fround(end)
  const looping = !!settings.kinematics?.loop
  const playbackTimes = looping ? times.slice() : times
  if (looping) {
    // glTF timestamps are float32. Sample each clock at its own endpoint,
    // keeping even very close authored keys in strictly increasing order.
    playbackTimes[playbackTimes.length - 1] = encodedEnd
    for (let i = playbackTimes.length - 2; i > 0; i--) {
      if (i < playbackTimes.length - 2 && playbackTimes[i] < playbackTimes[i + 1]) break
      playbackTimes[i] = beforeEnd(playbackTimes[i + 1])
    }
  }
  const rules = sources.flatMap((source) =>
    source.constraints.map((pin) => {
      const { point, matrix } = cachedVertex(source, times.indexOf(pin.start), pin.vertex)
      return {
        object: source.name,
        source,
        pin,
        data: [
          pin.vertex,
          pin.start,
          pin.end === end ? encodedEnd : Math.min(pin.end, encodedEnd),
          pin.toleranceMm ?? toleranceMm,
          Number(pin.minRiseMm !== undefined),
          Number(!!pin.anchorMm),
          ...(pin.anchorMm ?? point),
          ...matrix,
        ],
      }
    }),
  )

  // Replay only off-grid witnesses, sorted and grouped so multiple pins
  // share one timeline and each requested pose is generated once.
  async function checkWitnesses(
    intervals: ReturnType<Awaited<ReturnType<typeof playbackFrames>>['pinIntervals']>,
    module?: WebAssembly.Module,
  ) {
    const reports = new Map<number, { sample: number; errorMm: number; passed: boolean }>()
    const pending = new Map<number, number[]>()
    const witnesses = intervals.flatMap((interval, i) => {
      if (interval.status !== 'violation' || interval.sample === undefined) return []
      const rule = rules[i]
      // A GLB encodes time as float32. Map its last instant back to the
      // authored end before sampling a loop or a discrete physics clock.
      const sample = interval.sample === encodedEnd ? end : interval.sample
      return [{ rule, sample, i }]
    })
    if (!witnesses.length) return reports
    const width = 40
    const task = fixedBatch('pin_source_v1', width * witnesses.length, module)
    for (const [row, { rule, sample }] of witnesses.entries()) {
      const { source, pin, data } = rule
      const offset = width * row
      task.packet.set(data.slice(4), offset)
      const step = times.indexOf(sample)
      if (step >= 0) {
        const { point, matrix } = cachedVertex(source, step, pin.vertex)
        task.packet.set(point, offset + 21)
        task.packet.set(matrix, offset + 24)
      } else {
        const rows = pending.get(sample) ?? []
        rows.push(row)
        pending.set(sample, rows)
      }
    }
    if (pending.size) {
      const extra = [...pending.keys()].sort((a, b) => a - b)
      let cursor = 0
      for await (const { model } of timeline(scene, capture).frames(extra)) {
        for (const row of pending.get(extra[cursor++])!) {
          const { source, pin } = witnesses[row].rule
          const { positions, matrix } = sourcePose(model, source)
          task.packet.set(positions.slice(3 * pin.vertex, 3 * pin.vertex + 3), row * width + 21)
          task.packet.set(matrix, row * width + 24)
        }
      }
      if (cursor !== extra.length) throw Error('Incomplete source trajectory')
    }
    if (task.run()) throw Error('Invalid source pin witness')
    for (const [row, { i, sample, rule }] of witnesses.entries()) {
      const errorMm = task.packet[row * width]
      reports.set(i, { sample, errorMm, passed: errorMm <= (rule.pin.toleranceMm ?? toleranceMm) })
    }
    return reports
  }
  return async (bytes: Uint8Array, module?: WebAssembly.Module) => {
    const clip = await playbackFrames(
      bytes,
      new Set(objects),
      playbackTimes,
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
    const intervals = rules.length ? clip.pinIntervals(rules, pinDepth) : []
    const witnesses = await checkWitnesses(intervals, module)
    const contacts = []
    const results = []
    for (const { name, positions, sampled, matrices, constraints } of sources) {
      const delivered = poses[0].model
      const points = delivered.meshes[delivered.objects[name].mesh].positions
      if (points.length !== positions.length) throw Error('Vertex count changed: ' + name)
      const base = 3 + header.length
      const offset = base + 2 * positions.length
      const morph = clip.morphs.get(name)
      const suffix: ArrayLike<number>[] = []
      if (sampled || morph || constraints.length)
        suffix.push([Number(!!sampled), morph?.targets.length ?? 0])
      if (sampled) suffix.push(sampled.subarray(positions.length))
      if (morph)
        suffix.push(
          playbackTimes,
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
        looping ? 'trajectory_v4' : uniformIndices ? 'trajectory_v3' : 'trajectory_v2',
        suffix.reduce((size, chunk) => size + chunk.length, cursor),
        module,
      )
      for (const chunk of suffix) {
        task.packet.set(chunk, cursor)
        cursor += chunk.length
      }
      task.packet.set([positions.length / 3, times.length, toleranceMm])
      task.packet.set(header, 3)
      task.packet.set(sampled?.subarray(0, positions.length) ?? positions, base)
      task.packet.set(points, base + positions.length)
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
        const sourceAtSample = witnesses.get(contacts.length)
        contacts.push({
          ...(sourceAtSample && { sourceAtSample }),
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
        ...(uniformIndices && {
          kinematics: readRates(
            task.packet,
            5 + 14 * constraints.length,
            times,
            uniformIndices,
            settings.kinematics!,
          ),
        }),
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
      passed:
        results.every((r) => !r.failures && r.kinematics?.passed !== false) &&
        contacts.every((c) => c.passed),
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
