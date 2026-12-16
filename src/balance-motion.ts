import { playbackTime } from './animation-clock.js'
import { z } from 'zod'
import { captureVertices, vertexDrift } from './mesh-packet.js'
import { animationTime, splineBasis, trackBasis } from './animation.js'
import { id } from './id.js'
import { fixedBatch } from './physics/rigid-runtime.js'
import { auditSupport, supportAuditShape, type SupportSample } from './support-audit.js'
import type { Scene } from './types.js'

const shape = z
  .strictObject(supportAuditShape)
  .omit({ review: true, summaryOnly: true, replay: true })
  .extend({
    mode: z
      .enum(['constant', 'keys'])
      .default('constant')
      .describe(
        'Use keys to vary XY correction over time while retaining authored easing and key times.',
      ),
    refineStep: z
      .number()
      .positive()
      .optional()
      .describe(
        'Also fit and verify on a finer time grid with this maximum interval in seconds. Recheck both grids before returning changes.',
      ),
    root: id.describe('Top-level part with a position track. Its descendants carry the loads.'),
    maxShiftMm: z.number().positive(),
    times: supportAuditShape.times.unwrap().min(2),
  })
export const balanceMotionShape = shape.shape

export function solveMotion(samples: SupportSample[], margin: number, module?: WebAssembly.Module) {
  const batch = fixedBatch(
    'support_motion_v1',
    3 + samples.reduce((n, s) => n + 3 + 2 * s.polygon.length, 0),
    module,
  )
  const p = batch.packet
  p[0] = margin
  writeSamples(p, 3, samples, false)
  const code = batch.run()
  if (code === -2) return null
  if (code) throw Error('Invalid support motion packet')
  return [batch.packet[1], batch.packet[2]] as [number, number]
}

function writeSamples(p: Float64Array, i: number, samples: SupportSample[], keyed: boolean) {
  for (const { polygon, load, accelerationFactor } of samples) {
    if (keyed) p[i++] = accelerationFactor ?? 0
    p[i++] = polygon.length
    p.set(load, i)
    i += 2
    for (const point of polygon) {
      p.set(point, i)
      i += 2
    }
  }
}

type Animation = NonNullable<Scene['animation']>
export function solveKeyMotion(
  animation: Animation,
  track: Animation['tracks'][number],
  times: number[],
  samples: SupportSample[],
  margin: number,
  limit: number,
  module?: WebAssembly.Module,
) {
  const count = track.keys.length
  const spline = track.interpolation === 'bspline'
  const width = spline ? 9 : 4
  const size = 6 + times.length * width + samples.reduce((n, s) => n + 4 + s.polygon.length * 2, 0)
  const batch = fixedBatch('support_keys_v1', Math.max(count * 2, size), module)
  const p = batch.packet
  p.set([
    count,
    Number(!!animation.loop),
    margin,
    limit,
    times.length,
    Number(times.length !== samples.length) + (spline ? 2 : 0),
  ])
  let i = 6
  for (const time of times) {
    p[i++] = time
    const t = animationTime(animation, time)
    p.set(spline ? splineBasis(track.keys, t).flat() : trackBasis(track, t), i)
    i += width - 1
  }
  writeSamples(p, i, samples, true)
  p.fill(0, size)
  const code = batch.run()
  if (code === -2) return null
  if (code) throw Error('Invalid keyed motion packet')
  return track.keys.map((key, k) => ({
    time: playbackTime(animation, key.time),
    shiftXY: [batch.packet[2 * k], batch.packet[2 * k + 1]] as [number, number],
  }))
}

export function fitBalance(scene: Scene, input: z.input<typeof shape>) {
  return balanceMotion(scene, shape.parse(input))
}

export async function balanceMotion(scene: Scene, args: z.output<typeof shape>) {
  const { root, maxShiftMm } = args
  const animation = structuredClone(scene.animation)
  const track = animation?.tracks.find((t) => t.target === 'parts.' + root + '.position')
  if (!animation || !track || !scene.parts?.[root] || scene.parts[root].parent)
    throw Error('Expected an animated top-level part with a position track')
  if (args.inertial?.checkFriction)
    throw Error('Use audit_support on the candidate for a friction proof')
  const options = { ...args, summaryOnly: true, review: false }
  let remaining = 6_000_000
  async function capture(grid: typeof options) {
    const samples: SupportSample[] = []
    const times: number[] = []
    const references: Float64Array[] = []
    const report = await auditSupport(scene, grid, {
      footprint: (s) => samples.push(s),
      pose: (model, time) => {
        times.push(time)
        const snapshot = captureVertices(model, args.objects)
        remaining -= snapshot.length
        if (remaining < 0) throw Error('Motion correction exceeds 6 million support coordinates')
        references.push(snapshot)
      },
    })
    return { samples, times, references, report, grid }
  }
  const base = await capture(options)
  const refined = args.refineStep
    ? await capture({ ...options, times: base.times, maxStep: args.refineStep })
    : undefined
  const before = base.report
  const reports = { before, refinedBefore: refined?.report }
  if (before.passed && (!refined || refined.report.passed))
    return { status: 'balanced' as const, ...reports }
  if (
    base.samples.length !== before.sampleCount ||
    (refined && refined.samples.length !== refined.report.sampleCount)
  )
    return { status: 'missingSupport' as const, ...reports }
  const { samples, times } = refined && !refined.report.passed ? refined : base
  const keyed = args.mode === 'keys'
  const shiftXY = keyed ? undefined : solveMotion(samples, args.minMargin)
  if (shiftXY === null) return { status: 'infeasible' as const, ...reports }
  if (shiftXY && Math.hypot(...shiftXY) > maxShiftMm)
    return { status: 'limit' as const, ...reports, shiftXY }
  const keyShifts = keyed
    ? solveKeyMotion(animation, track, times, samples, args.minMargin, maxShiftMm)
    : undefined
  if (keyShifts === null) return { status: 'unresolved' as const, ...reports }
  const correction = { shiftXY, keyShifts }
  if (!shiftXY?.some(Boolean) && !keyShifts?.some((k) => k.shiftXY.some(Boolean)))
    return { status: 'unchanged' as const, ...reports }
  for (const [k, key] of track.keys.entries()) {
    const [dx, dy] = shiftXY ?? keyShifts![k].shiftXY
    if (!Array.isArray(key.value)) throw Error('Expected vector position keys')
    key.value = [key.value[0] + dx, key.value[1] + dy, key.value[2]]
  }
  let driftMm = 0
  async function recheck({ grid, references }: typeof base) {
    let index = 0
    return auditSupport({ ...scene, animation }, grid, {
      pose: (model) => {
        driftMm = Math.max(driftMm, vertexDrift(model, args.objects, references[index++]))
      },
    })
  }
  const after = await recheck(base)
  const refinedAfter = refined ? await recheck(refined) : undefined
  const result = { ...reports, after, refinedAfter, ...correction, driftMm }
  if (driftMm > 1e-6) return { status: 'movedSupport' as const, ...result }
  if (!after.passed || (refinedAfter && !refinedAfter.passed))
    return { status: 'rejected' as const, ...result }
  return { status: 'corrected' as const, ...result, changes: { animation } }
}
