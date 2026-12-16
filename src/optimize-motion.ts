import { auditGlbGaps, glbGapOptions } from './gap-audit.js'
import { prepareTrajectory, trajectoryShape } from './trajectory.js'
import { rotationObserver } from './audit-frames.js'
import { MotionSamplingError, sampleTimes } from './clip.js'
import { z } from 'zod'
import { sha256 } from './digest.js'
import { glb } from './glb.js'
import { bakeRate, bakeSchema, bakeSettings } from './glb-motion.js'
import { auditGlbMotion, playbackShape } from './playback-audit.js'
import { aspectSchema } from './shot.js'
import { auditGlbSupport, glbSupportShape } from './support-audit.js'
import { captureShape } from './timeline.js'
import type { Frame } from './types.js'

const distinct = (values: number[]) => new Set(values).size === values.length
export const optimizeMotionShape = {
  ...captureShape,
  shot: z.boolean().default(false),
  aspect: aspectSchema.optional(),
  duration: bakeSchema.shape.duration,
  candidates: z
    .array(bakeRate)
    .min(1)
    .max(16)
    .refine(distinct, 'Choose distinct bake rates')
    .describe('Candidate GLB bake rates in integer fps. Every rate is checked.'),
  trajectory: z
    .strictObject(trajectoryShape)
    .optional()
    .describe('Check selected vertices against source motion independently of bake rate.'),
  gaps: glbGapOptions.optional(),
  geometry: z.strictObject(playbackShape).optional(),
  support: z
    .strictObject(glbSupportShape)
    .omit({ summaryOnly: true, hz: true })
    .extend({
      rates: z
        .array(glbSupportShape.hz.unwrap())
        .min(1)
        .max(12)
        .refine(distinct, 'Choose distinct observation rates'),
    })
    .optional(),
}
const options = z.strictObject(optimizeMotionShape)

// Keep selection independent of frame count. Key alignment can make a denser
// bake fail where a smaller one passed, so binary search is unsound.
export async function optimizeMotion(
  frame: Frame,
  input: z.input<typeof options>,
  module?: WebAssembly.Module,
) {
  const { candidates, geometry, gaps, support, trajectory, duration, ...capture } = options.parse(input)
  if (!geometry && !gaps && !support && !trajectory)
    throw Error('Choose geometry or support checks, gap limits or a source trajectory')
  const compare = trajectory
    ? await prepareTrajectory(frame, {
        ...trajectory,
        duration,
        replay: capture.replay,
        simulation: capture.simulation,
      })
    : undefined
  const rotating = support?.loads.filter((l) => l.inertiaKgMm2).map((l) => l.object) ?? []
  if (trajectory)
    for (const name of trajectory.objects) if (!rotating.includes(name)) rotating.push(name)
  const results = []
  let winner: { fps: number; bytes: number; sha256: string } | undefined
  for (const fps of candidates) {
    try {
      const motion = { fps, duration }
      // An authored full turn can disappear entirely during coarse baking.
      // Check the source before the GLB can lose those intermediate poses.
      if (rotating.length && !frame.scene.physics) {
        const settings = bakeSettings(frame.scene, motion, capture)
        rotationObserver(frame.scene, rotating, sampleTimes(settings.duration, fps), false)
      }
      const bytes = await glb(frame, { ...capture, motion })
      const distances = gaps ? await auditGlbGaps(bytes, gaps, module) : undefined
      const audit = geometry ? await auditGlbMotion(bytes, geometry, module) : undefined
      const path = await compare?.(bytes, module)
      const worst = path?.results.reduce((a, b) => (a.maxErrorMm >= b.maxErrorMm ? a : b))
      const failed = audit?.results.filter((r) => r.failures) ?? []
      const observations = []
      if (support) {
        const { rates, ...checks } = support
        for (const hz of rates) {
          const r = await auditGlbSupport(bytes, { ...checks, hz, summaryOnly: true }, module)
          const worst = r.timeline.find((t) => t.sample === r.lowestMarginSample)
          observations.push({
            hz: r.hz,
            passed: r.passed,
            failures: r.failures,
            firstFailure: r.firstFailure,
            minimumMarginMm: worst?.marginMm ?? null,
          })
        }
      }
      const candidate = {
        fps,
        bytes: bytes.byteLength,
        sha256: audit?.sha256 ?? path?.sha256 ?? distances?.sha256 ?? sha256(bytes),
        ...(distances && {
          gaps: {
            passed: distances.passed,
            hz: distances.hz,
            results: distances.results,
            ...(distances.continuous && { continuous: distances.continuous }),
          },
        }),
        passed:
          (distances?.passed ?? true) &&
          failed.length === 0 &&
          (path?.passed ?? true) &&
          observations.every((o) => o.passed),
        ...(path && {
          trajectory: {
            passed: path.passed,
            sampleCount: path.sampleCount,
            worst,
            firstFailedPin: path.contacts.find((c) => !c.passed) ?? null,
          },
        }),
        failedGeometry: failed.length,
        firstGeometryFailure: failed[0] ?? null,
        observations,
      }
      results.push(candidate)
      if (
        candidate.passed &&
        (!winner ||
          candidate.bytes < winner.bytes ||
          (candidate.bytes === winner.bytes && fps < winner.fps))
      )
        winner = candidate
    } catch (error) {
      if (!(error instanceof MotionSamplingError)) throw error
      results.push({ fps, passed: false as const, error: error.message })
    }
  }
  return {
    passed: !!winner,
    selected: winner
      ? {
          bytes: winner.bytes,
          sha256: winner.sha256,
          options: { ...capture, motion: { fps: winner.fps, duration } },
        }
      : null,
    results,
  }
}
