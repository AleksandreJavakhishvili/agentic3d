import { auditFrames, sampleShape } from './audit-frames.js'
import { z } from 'zod'
import { id } from './id.js'
import { surfaceGaps, surfaceWitness, type surfaceGap } from './surface-gap.js'
import { playbackFrames } from './playback-audit.js'
import { sha256 } from './digest.js'
import type { Model, Scene } from './types.js'

const rule = z.strictObject({
  first: id,
  second: id,
  min: z.number().nonnegative().optional(),
  max: z.number().nonnegative().optional(),
})
export const gapAuditShape = {
  pairs: z.array(rule).min(1).max(64),
  ...sampleShape,
}
const options = z.strictObject(gapAuditShape)
type Witness = ReturnType<typeof surfaceGap> & { sample: number }
type Summary = {
  limits: z.output<typeof rule>
  failures: number
  closest?: Witness
  farthest?: Witness
  firstFailure?: Witness
  lastFailure?: Witness
}

export function auditGaps(scene: Scene, args: z.output<typeof options>, module?: WebAssembly.Module) {
  return measure(auditFrames(scene, args), args.pairs, module)
}
export const glbGapOptions = z.strictObject({
  pairs: gapAuditShape.pairs,
  continuous: z.boolean().default(false),
  maxDepth: z.int().min(0).max(20).default(10),
  hz: z.number().positive().max(1000).default(120),
})
export async function auditGlbGaps(
  bytes: Uint8Array,
  input: z.input<typeof glbGapOptions>,
  module?: WebAssembly.Module,
) {
  const { pairs, hz, continuous, maxDepth } = glbGapOptions.parse(input)
  const ids = new Set(pairs.flatMap((p) => [p.first, p.second]))
  const playback = await playbackFrames(bytes, ids, hz, module)
  const result = await measure(playback, pairs, module)
  const sweep = continuous
    ? intervalReport(playback.gapIntervals(pairs, maxDepth), pairs, maxDepth)
    : undefined
  return {
    ...result,
    ...(sweep && { continuous: sweep }),
    passed: result.passed && (sweep?.passed ?? true),
    hz: playback.hz,
    duration: playback.duration,
    sha256: sha256(bytes),
  }
}
export function intervalReport(out: Float64Array, pairs: z.output<typeof rule>[], maxDepth: number) {
  const results = pairs.map((limits, i) => {
    const j = 15 * i
    const status = out[j] > 0 ? 'clear' : out[j] < 0 ? 'violation' : 'unresolved'
    const sample = out[j + 4]
    return {
      limits,
      status,
      evaluations: out[j + 1],
      ...(status !== 'clear' && {
        interval: [out[j + 2], out[j + 3]],
        ...(sample >= 0 && {
          movementBoundMm: out[j + 5],
          witness: { sample, ...surfaceWitness(out, j + 6, limits) },
        }),
      }),
    }
  })
  return { maxDepth, passed: results.every((r) => r.status === 'clear'), results }
}
type Pose = { model: Model }
async function measure(
  {
    frames,
    axis,
    samples,
  }: { frames: AsyncIterable<Pose> | Iterable<Pose>; axis: string; samples: number[] },
  pairs: z.output<typeof rule>[],
  module?: WebAssembly.Module,
) {
  if (pairs.length * samples.length > 4096) throw Error('Maximum 4096 pair measurements per audit')
  const results: Summary[] = pairs.map((limits) => {
    if (limits.min === undefined && limits.max === undefined)
      throw Error('Specify min or max for each pair')
    if ((limits.min ?? 0) > (limits.max ?? Infinity)) throw Error('Minimum exceeds maximum')
    return { limits, failures: 0 }
  })
  let index = 0
  for await (const { model } of frames) {
    const sample = samples[index++]
    const gaps = surfaceGaps(model, pairs, module)
    for (const [i, result] of results.entries()) {
      const { min = 0, max = Infinity } = result.limits
      const point = { sample, ...gaps[i] }
      if (!result.closest || point.distance < result.closest.distance) result.closest = point
      if (!result.farthest || point.distance > result.farthest.distance) result.farthest = point
      if (point.distance < min || point.distance > max) {
        result.failures++
        result.firstFailure ??= point
        result.lastFailure = point
      }
    }
  }
  return { units: 'mm', axis, samples, passed: results.every((r) => !r.failures), results }
}
