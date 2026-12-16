import { auditGlbGaps, glbGapOptions } from './gap-audit.js'
import { prepareTrajectory, trajectoryShape, type auditGlbTrajectory } from './trajectory.js'
import { rotationObserver } from './audit-frames.js'
import { MotionSamplingError } from './clip.js'
import { z } from 'zod'
import { sha256 } from './digest.js'
import { glb } from './glb.js'
import { bakeRate, bakeSchema, bakeSettings, bakeTimes } from './glb-motion.js'
import {
  auditGlbMotion,
  playbackShape,
  auditGlbSelfContact,
  selfSweepOptions,
} from './playback-audit.js'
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
  selfContact: selfSweepOptions.optional(),
  maxRefinements: z
    .int()
    .min(0)
    .max(8)
    .default(0)
    .describe(
      'Maximum additional source keys per rate. Retry clearance, self-contact or trajectory failures near the reported times.',
    ),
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

// A failing interval can expose a shortcut in an otherwise good bake.
// Re-sample the original source, never the failed interpolated pose.
function refinementTime(
  report: Awaited<ReturnType<typeof auditGlbGaps>> | undefined,
  path: Awaited<ReturnType<typeof auditGlbTrajectory>> | undefined,
  sweep: Awaited<ReturnType<typeof auditGlbSelfContact>> | undefined,
  times: number[],
) {
  const used = new Set(times.map(Math.fround))
  if (path?.contacts.some((c) => !c.source.passed)) return
  const rates = path?.results.flatMap((r) => (r.kinematics ? [r.kinematics] : [])) ?? []
  const motionTimes: number[] = []
  for (const { velocityMmS, accelerationMmS2, hz, loop } of rates) {
    if (loop) {
      if (!loop.gapMm.source.passed || !loop.velocityJumpMmS.source.passed) return
      if (!loop.velocityJumpMmS.passed || !loop.gapMm.passed)
        motionTimes.push(times.at(-1)! - 1 / hz, 1 / hz)
    }
    for (const measure of [accelerationMmS2, velocityMmS]) {
      if (!measure.source.passed) return
      for (const peak of [measure.error, measure.delivered]) {
        if (peak.passed) continue
        motionTimes.push(peak.time, peak.time - 1 / hz)
        if (measure === accelerationMmS2) motionTimes.push(peak.time + 1 / hz)
      }
    }
  }
  const intervals = report?.continuous?.results ?? []
  const errors =
    path?.results.filter((r) => r.failures).sort((a, b) => b.maxErrorMm - a.maxErrorMm) ?? []
  const witnesses = [
    ...(sweep?.results.map(
      (r) => r.sample ?? (r.interval && r.faces ? (r.interval[0] + r.interval[1]) / 2 : undefined),
    ) ?? []),
    ...intervals.filter((r) => r.status === 'violation').map((r) => r.witness?.sample),
    ...(report?.results.map((r) => r.firstFailure?.sample) ?? []),
    ...(path?.contacts.map((c) => c.continuous.sample) ?? []),
    ...(path?.contacts
      .filter((c) => !c.passed)
      .map((c) =>
        c.minRiseMm === undefined
          ? c.delivered.worstTime
          : c.delivered.dropMm > c.toleranceMm
            ? c.delivered.dropTime
            : c.source.riseTime,
      ) ?? []),
    ...motionTimes.filter((t) => t > 0 && t < times.at(-1)!),
    ...errors.map((r) => r.worstTime),
    ...intervals.filter((r) => r.status === 'unresolved').map((r) => r.witness?.sample),
  ]
  return witnesses.find((t) => t !== undefined && !used.has(Math.fround(t)))
}

// Keep selection independent of frame count. Key alignment can make a denser
// bake fail where a smaller one passed, so binary search is unsound.
export async function optimizeMotion(
  frame: Frame,
  input: z.input<typeof options>,
  module?: WebAssembly.Module,
) {
  const {
    candidates,
    geometry,
    gaps,
    selfContact,
    maxRefinements,
    support,
    trajectory,
    duration,
    ...capture
  } = options.parse(input)
  if (maxRefinements && !gaps && !selfContact && !trajectory)
    throw Error('Specify gaps, self-contact or trajectory for local refinement')
  if (!geometry && !gaps && !selfContact && !support && !trajectory)
    throw Error('Choose geometry or support checks, gap limits, self-contact or a source trajectory')
  const compare = trajectory
    ? await prepareTrajectory(frame, {
        ...trajectory,
        duration,
        replay: capture.replay,
        simulation: capture.simulation,
      })
    : undefined
  const rotating = rotationSubjects(support, trajectory?.objects)
  const results = []
  type Pin = Awaited<ReturnType<typeof auditGlbTrajectory>>['contacts'][number]
  let sourceFailure: Pin | undefined
  type Attempt = { fps: number; extraTimes?: number[] }
  let winner: (Attempt & { bytes: number; sha256: string }) | undefined
  const attempts: Attempt[] = candidates.map((fps) => ({ fps }))
  for (const attempt of attempts) {
    const { fps, extraTimes = [] } = attempt
    if (sourceFailure && extraTimes.length) continue
    try {
      const motion = { ...attempt, duration }
      // An authored full turn can disappear entirely during coarse baking.
      // Check the source before the GLB can lose those intermediate poses.
      if (rotating.length && !frame.scene.physics) {
        const settings = bakeSettings(frame.scene, motion, capture)
        rotationObserver(frame.scene, rotating, bakeTimes(settings), false)
      }
      const bytes = await glb(frame, { ...capture, motion })
      const sweep = selfContact ? await auditGlbSelfContact(bytes, selfContact, module) : undefined
      const distances = gaps ? await auditGlbGaps(bytes, gaps, module) : undefined
      const audit = geometry ? await auditGlbMotion(bytes, geometry, module) : undefined
      const path = await compare?.(bytes, module)
      // A denser export can expose a source violation that a smaller,
      // already passing file hid. The source is shared by every rate.
      sourceFailure ??= path?.contacts.find(
        (c) => c.sourceAtSample?.passed === false || !c.source.passed,
      )
      const worst = path?.results.reduce((a, b) => (a.maxErrorMm >= b.maxErrorMm ? a : b))
      const holds = path?.contacts.filter((c) => c.minRiseMm === undefined) ?? []
      const failed = audit?.results.filter((r) => r.failures) ?? []
      const observations = await observeSupportRates(bytes, support, module)
      const candidate = {
        ...attempt,
        bytes: bytes.byteLength,
        sha256: audit?.sha256 ?? path?.sha256 ?? distances?.sha256 ?? sweep?.sha256 ?? sha256(bytes),
        ...(sweep && { selfContact: sweep }),
        ...(distances && {
          gaps: {
            passed: distances.passed,
            hz: distances.hz,
            results: distances.results,
            ...(distances.continuous && { continuous: distances.continuous }),
          },
        }),
        passed:
          (sweep?.passed ?? true) &&
          (distances?.passed ?? true) &&
          failed.length === 0 &&
          (path?.passed ?? true) &&
          observations.every((o) => o.passed),
        ...(path && {
          trajectory: {
            passed: path.passed,
            sampleCount: path.sampleCount,
            worst,
            ...(trajectory?.kinematics && {
              kinematics: path.results.map(({ object, kinematics }) => ({ object, ...kinematics })),
            }),
            ...(holds.length > 0 && {
              holds: {
                count: holds.length,
                maxSourceDriftMm: Math.max(...holds.map((c) => c.source.driftMm)),
                maxPlaybackDriftMm: Math.max(...holds.map((c) => c.delivered.driftMm)),
              },
            }),
            firstFailedPin: path.contacts.find((c) => !c.passed) ?? null,
          },
        }),
        failedGeometry: failed.length,
        firstGeometryFailure: failed[0] ?? null,
        observations,
      }
      results.push(candidate)
      if (
        (sweep?.passed === false || distances?.passed === false || path?.passed === false) &&
        !sourceFailure &&
        extraTimes.length < maxRefinements
      ) {
        const next = refinementTime(
          distances,
          path,
          sweep,
          bakeTimes(bakeSettings(frame.scene, motion, capture)),
        )
        if (next !== undefined)
          attempts.push({ fps, extraTimes: [...extraTimes, next].sort((a, b) => a - b) })
      }
      if (
        candidate.passed &&
        (!winner ||
          candidate.bytes < winner.bytes ||
          (candidate.bytes === winner.bytes && fps < winner.fps))
      )
        winner = candidate
    } catch (error) {
      if (!(error instanceof MotionSamplingError)) throw error
      results.push({ ...attempt, passed: false as const, error: error.message })
    }
  }
  if (sourceFailure) {
    winner = undefined
    for (const result of results) result.passed = false
  }
  return {
    ...(sourceFailure && { sourceFailure }),
    passed: !!winner,
    selected: winner
      ? {
          bytes: winner.bytes,
          sha256: winner.sha256,
          options: {
            ...capture,
            motion: {
              fps: winner.fps,
              duration,
              ...(winner.extraTimes && { extraTimes: winner.extraTimes }),
            },
          },
        }
      : null,
    results,
  }
}

type SupportChecks = z.output<typeof optimizeMotionShape.support>
export function rotationSubjects(support: SupportChecks, objects: string[] = []) {
  return [
    ...new Set([
      ...(support?.loads.filter((l) => l.inertiaKgMm2).map((l) => l.object) ?? []),
      ...objects,
    ]),
  ]
}
export async function observeSupportRates(
  bytes: Uint8Array,
  support: SupportChecks,
  module?: WebAssembly.Module,
) {
  const observations = []
  if (support) {
    const { rates, ...checks } = support
    for (const hz of rates) {
      const r = await auditGlbSupport(bytes, { ...checks, hz, summaryOnly: true }, module)
      const worst = r.timeline.find((t) => t.sample === r.lowestMarginSample)
      observations.push({
        hz: r.hz,
        sampleCount: r.sampleCount,
        passed: r.passed,
        failures: r.failures,
        firstFailure: r.firstFailure,
        minimumMarginMm: worst?.marginMm ?? null,
      })
    }
  }

  return observations
}
