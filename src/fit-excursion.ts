import { balanceExportShape, retimeAnimation } from './balance-export.js'
import { supportSearch, requestedRates } from './support-rates.js'
import { motionSummary } from './motion-summary.js'
import { compareGlbMotion, compareMotionShape } from './compare-motion.js'
import { resampleControls } from './smooth-motion.js'
import { chainTargets, chainMotionShape, ChainReachError, solveChains } from './chain-motion.js'
import { z } from 'zod'
import { sampleTimes } from './clip.js'
import { timeWindow } from './animation-clock.js'
import { optimizeMotionShape, rotationSubjects } from './optimize-motion.js'
import { rotationObserver } from './audit-frames.js'
import { bakeRate, bakeSchema, bakeSettings, bakeTimes } from './glb-motion.js'
import { glb, interchangeSchema } from './glb.js'
import { auditGlbMotion, excursionPoint, playbackShape, playbackIntervals } from './playback-audit.js'
import { auditGlbVisibility, visibilityOptions } from './motion-visibility.js'
import { fixedBatch } from './physics/rigid-runtime.js'
import { evaluate } from './scene.js'
import { stageSampler } from './animation.js'
import type { Scene } from './types.js'

export const fitExcursionShape = {
  object: excursionPoint.object,
  vertex: excursionPoint.vertex.default('center'),
  axis: excursionPoint.axis.default('z'),
  reference: timeWindow.describe(
    'Reference interval in seconds. Smoothing can change interpolated motion between preserved keys.',
  ),
  window: timeWindow.describe('Edited interval. Both ends must already be keyed on all controls.'),
  controls: z
    .array(z.string().regex(/^parts\.[a-zA-Z][a-zA-Z0-9_-]{0,63}\.(rotation|position)$/))
    .min(1)
    .max(32)
    .refine((a) => new Set(a).size === a.length, 'Duplicate control'),
  ratio: z.number().positive().max(4),
  tolerance: z
    .number()
    .nonnegative()
    .max(1)
    .default(0.015)
    .describe('Absolute tolerance on the measured ratio.'),
  fade: z
    .number()
    .min(0)
    .max(0.5)
    .default(0.15)
    .describe('Fraction of the window at each edge over which to fade the correction.'),
  retryWithoutFade: z
    .boolean()
    .default(false)
    .describe(
      'If a scaled edit fails comparison, retry without edge fading within the same attempt budget. All checks remain required.',
    ),
  maxBakeFps: bakeRate
    .optional()
    .describe(
      'After failed inertial support with smooth enabled, try higher source-rate multiples up to this ceiling before any timing retries. Each export counts against maxAttempts.',
    ),
  timeScales: balanceExportShape.timeScales.describe(
    'After failed inertial support, retry the whole motion at these duration multipliers above 1 in ascending order. All trials share maxAttempts. Omit to lock timing.',
  ),
  maxAttempts: z.int().min(1).max(16).default(8),
  motion: bakeSchema,
  smooth: z
    .boolean()
    .default(false)
    .describe(
      'Solve on the original uniform grid and smooth controls and driven limbs across the clip to a higher multiple of its fps. Keeps source poses outside the window, changes between-key motion.',
    ),
  compare: z
    .strictObject(compareMotionShape)
    .optional()
    .describe(
      'Require original world poses or scaled motion. With smoothing the original is baked at the source rate.',
    ),
  support: optimizeMotionShape.support,
  retryFailedRateFirst: optimizeMotionShape.retryFailedRateFirst,
  solve: chainMotionShape.chains
    .optional()
    .describe('Re-solve existing two-link tracks inside the edit window and check their GLB joints.'),
  interchange: interchangeSchema.optional(),
  geometry: z
    .strictObject({
      ...playbackShape,
      excursions: playbackShape.excursions.unwrap().max(126).default([]),
    })
    .optional(),
  visibility: visibilityOptions.optional(),
}
const schema = z.strictObject(fitExcursionShape)
type Settings = z.output<typeof schema>
type Animation = NonNullable<Scene['animation']>

function prepare(
  animation: Animation,
  { controls, window, fade }: Settings,
  module?: WebAssembly.Module,
) {
  const packet = [1, fade]
  const tracks = controls.map((target) => {
    const index = animation.tracks.findIndex((t) => t.target === target)
    const track = animation.tracks[index]
    if (!track || track.interpolation === 'bspline' || track.interpolation === 'step')
      throw Error('Expected a continuous keyed control: ' + target)
    const keys = track.keys
    const start = keys.findIndex((k) => k.time === window.start)
    const end = keys.findIndex((k) => k.time === window.end)
    if (start < 0 || end - start < 2)
      throw Error('Need both window anchors and at least one interior key: ' + target)
    const rotation = target.endsWith('.rotation')
    packet.push(end - start + 1, Number(rotation))
    const offset = packet.length
    for (let i = start; i <= end; i++) {
      const { time, value } = keys[i]
      if (typeof value === 'number') throw Error('Expected a vector control')
      if (
        rotation &&
        i > start &&
        value.some((x, j) => Math.abs(x - packet[packet.length - 3 + j]) > 180)
      )
        throw Error('Unwrap or subdivide rotations before fitting: ' + target)
      packet.push(time, ...value)
    }
    return { index, start, end, offset }
  })
  const batch = fixedBatch('amplitude_v1', packet.length, module)
  return (gain: number, edgeFade = fade) => {
    batch.packet.set(packet)
    batch.packet[0] = gain
    batch.packet[1] = edgeFade
    if (batch.run()) return null
    const next = structuredClone(animation)
    for (const { index, start, end, offset } of tracks) {
      for (let i = start + 1; i < end; i++) {
        const k = offset + 4 * (i - start) + 1
        next.tracks[index].keys[i].value = [batch.packet[k], batch.packet[k + 1], batch.packet[k + 2]]
      }
    }
    return next
  }
}

type Ranges = Record<'x' | 'y' | 'z', number>
type SupportReport = Awaited<ReturnType<ReturnType<typeof supportSearch>>>
type Attempt = {
  fps?: number
  timeScale?: number
  rangesMm?: { reference: Ranges; window: Ranges }
  fade: number
  gain: number
  ratio: number | null
  travelMm: number | null
  referenceMm?: number
  passed: boolean
  reason?: string
  comparison?: Awaited<ReturnType<typeof compareGlbMotion>>
  observations?: SupportReport['observations']
  sweep?: SupportReport['sweep']
  rejectedAt?: SupportReport['rejectedAt']
}
// Probe the proportional estimate first. Refine a measured crossing when
// possible. Otherwise split an unexplored interval, including nonmonotone rigs.
function nextGain(trials: Attempt[], target: number) {
  if (!trials.length) return 1
  const first = trials[0].ratio!
  const ordered = trials.slice().sort((a, b) => a.gain - b.gain)
  const fresh = (n: number) => ordered.every((t) => Math.abs(n - t.gain) > 1e-7)
  const estimate = first > 0 ? Math.min(4, target / first) : 2
  if (fresh(estimate)) return estimate
  const gaps = ordered.slice(1).map((b, i) => ({ a: ordered[i], b }))
  for (const { a, b } of gaps) {
    if (a.ratio === null || b.ratio === null || (a.ratio - target) * (b.ratio - target) >= 0) continue
    const t = (target - a.ratio) / (b.ratio - a.ratio)
    const guess = a.gain + (b.gain - a.gain) * Math.max(0.1, Math.min(0.9, t))
    if (fresh(guess)) return guess
  }
  for (const n of first > target ? [0, 2, 4] : [2, 4, 0]) if (fresh(n)) return n
  const { a, b } = gaps.sort((x, y) => y.b.gain - y.a.gain - (x.b.gain - x.a.gain))[0]
  return (a.gain + b.gain) / 2
}

// A requested extra pose can land exactly on a regular key after retiming.
// Keep it once, using the same float precision as the GLB stream.
function stretchBake(motion: Settings['motion'], duration: number, factor: number): Settings['motion'] {
  const { extraTimes, ...regular } = motion
  if (!extraTimes) return { ...regular, duration }
  const used = new Set(sampleTimes(duration, motion.fps).map(Math.fround))
  const extras = extraTimes
    .map((t) => t * factor)
    .filter((t) => {
      const key = Math.fround(t)
      if (used.has(key)) return false
      used.add(key)
      return true
    })
  return { ...regular, duration, ...(extras.length && { extraTimes: extras }) }
}

export async function fitExcursion(
  scene: Scene,
  input: z.input<typeof schema>,
  module?: WebAssembly.Module,
) {
  const { bytes, audit, ...report } = await fitExcursionGlb(scene, input, module)
  return report
}

/** Return the exact accepted delivery and its geometry measurements without another bake. */
export async function fitExcursionGlb(
  scene: Scene,
  { referenceGlb, ...input }: z.input<typeof schema> & { referenceGlb?: Uint8Array },
  module?: WebAssembly.Module,
) {
  const settings = schema.parse(input)
  if (referenceGlb !== undefined && !settings.compare)
    throw Error('Supply compare checks with referenceGlb')
  let original: Uint8Array | undefined =
    referenceGlb === undefined ? undefined : Uint8Array.from(referenceGlb)
  const {
    object,
    axis,
    vertex,
    reference,
    window,
    motion,
    interchange,
    geometry,
    visibility,
    ratio,
    tolerance,
  } = settings
  const animation = scene.animation
  if (!animation || animation.timing) throw Error('Fit an authored clip before retiming')
  if (window.start < reference.end && reference.start < window.end)
    throw Error('Keep reference and edit windows disjoint')
  if (Math.max(reference.end, window.end) > Math.min(animation.duration, motion.duration ?? Infinity))
    throw Error('Both windows must fit within the exported animation')
  const { solve, controls, support, smooth } = settings
  const scales = [...new Set(settings.timeScales)].sort((a, b) => a - b)
  if (scales.length) {
    if (!support?.inertial) throw Error('Timing retries require inertial support checks')
    if (scene.physics || (motion.duration ?? animation.duration) !== animation.duration)
      throw Error('Timing retries require a full authored clip without a simulation clock')
    const longest = animation.duration * scales.at(-1)!
    if (longest > 60) throw Error('Timing retries must fit within 60 seconds')
    for (const hz of requestedRates(support.rates)) playbackIntervals(Math.fround(longest), hz)
  }
  const driven = chainTargets(solve ?? [])
  if (controls.some((t) => driven.has(t))) throw Error('Cannot fit a control driven by a chain')
  const targets = [...controls, ...driven]
  let solveRate = motion.fps
  if (smooth) {
    if (
      motion.interpolation !== 'LINEAR' ||
      (motion.duration ?? animation.duration) !== animation.duration
    )
      throw Error('Smooth the full clip with LINEAR playback')
    const sizes = new Set(
      targets.map((name) => animation.tracks.find((t) => t.target === name)?.keys.length),
    )
    const spans = (sizes.values().next().value ?? 0) - 1
    solveRate = Math.round(spans / animation.duration)
    if (sizes.size !== 1 || solveRate < 1 || Math.abs(solveRate * animation.duration - spans) > 1e-9)
      throw Error('Smooth controls and driven limbs must share one whole-number source rate')
  }
  const higherRates: number[] = []
  if (settings.maxBakeFps !== undefined) {
    if (!smooth || !support?.inertial) throw Error('Bake retries require smoothing and inertial support')
    for (let fps = motion.fps + solveRate; fps <= settings.maxBakeFps; fps += solveRate)
      higherRates.push(fps)
    if (!higherRates.length) throw Error('maxBakeFps must allow a higher source-rate multiple')
  }
  const observe = supportSearch(support, settings.retryFailedRateFirst, module)
  const rotating = rotationSubjects(support)
  const chains = [...(geometry?.chains ?? []), ...(solve ?? []).map((c) => c.parts)]
  const adjust = prepare(animation, settings, module)
  const originalOptions = { shot: false, motion, ...(interchange && { interchange }) }
  const excursions = [reference, window].map((interval) => ({
    ...interval,
    object,
    axis,
    vertex,
    minMm: 0,
    maxMm: Number.MAX_VALUE,
  }))
  const trials: Attempt[] = []
  // Report the closest measured attempt on rejection, even when subsequent
  // probes go out of reach. Do not attach rejected bytes to the response.
  const measurements = new Map<Attempt, ReturnType<typeof motionSummary>>()
  function summary(trial: Attempt) {
    return {
      passed: trial.passed,
      attempts: trials.length,
      ...(trial.fps && { fps: trial.fps }),
      ...(trial.reason && { reason: trial.reason }),
      gain: trial.gain,
      fade: trial.fade,
      ...(trial.timeScale && { timeScale: trial.timeScale }),
      referenceMm: trial.referenceMm,
      travelMm: trial.travelMm,
      ratio: trial.ratio,
      rangesMm: trial.rangesMm,
      geometry: measurements.get(trial),
      ...(trial.comparison && { comparison: motionSummary(trial.comparison) }),
      ...(trial.sweep && { sweep: trial.sweep }),
      ...(trial.rejectedAt && { rejectedAt: trial.rejectedAt }),
      ...(!trial.sweep && !trial.rejectedAt && trial.observations && { support: trial.observations }),
    }
  }
  let referenceMm = 0
  let fade = settings.fade
  let retryGain: number | undefined
  let restart = 0
  for (let i = 0; trials.length < settings.maxAttempts; i++) {
    // Gain estimates made with a different fade no longer bracket this curve.
    // The unchanged first trial is shared by both searches.
    const probes = (restart ? [trials[0], ...trials.slice(restart)] : trials).filter(
      (t) => !t.timeScale && (!t.fps || t.fps === motion.fps),
    )
    const gain = retryGain ?? nextGain(probes, ratio)
    retryGain = undefined
    let candidate = i ? adjust(gain, fade) : animation
    if (!candidate) {
      trials.push({ fade, gain, passed: false, travelMm: null, ratio: null, reason: 'control limits' })
      continue
    }
    if (i && solve) {
      try {
        candidate = solveChains(scene, candidate, solve, solveRate, module, { ...window, controls })
          .changes.animation
      } catch (error) {
        if (!(error instanceof ChainReachError)) throw error
        trials.push({ fade, gain, passed: false, travelMm: null, ratio: null, reason: error.message })
        continue
      }
    }
    // Always resample the same solved keys. Smoothing an earlier retry would
    // change the curve and could accumulate drift across attempts.
    const solved = { ...scene, animation: candidate }
    const queue = [{ fps: motion.fps, timeScale: 1 }]
    const atRate = (fps: number) =>
      smooth ? { ...solved, ...resampleControls(solved, fps, targets, module).changes } : solved
    const primary = atRate(motion.fps)
    for (const { fps, timeScale } of queue) {
      if (trials.length >= settings.maxAttempts) break
      const slowed = timeScale !== 1
      const refined = fps !== motion.fps
      const authored = refined ? atRate(fps) : primary
      const frame = evaluate(slowed ? retimeAnimation(authored, timeScale) : authored)
      const options =
        slowed || refined
          ? {
              ...originalOptions,
              motion: stretchBake({ ...motion, fps }, frame.scene.animation!.duration, timeScale),
            }
          : originalOptions
      const attemptRate = higherRates.length ? { fps } : {}
      const scaleWindow = <T extends { start: number; end: number }>(w: T) => ({
        ...w,
        start: w.start * timeScale,
        end: w.end * timeScale,
      })
      if (rotating.length && !frame.scene.physics)
        rotationObserver(
          frame.scene,
          rotating,
          bakeTimes(bakeSettings(frame.scene, options.motion)),
          false,
        )
      const bytes = await glb(frame, options)
      const audit = await auditGlbMotion(
        bytes,
        {
          ...geometry,
          chains,
          contacts: geometry?.contacts.map(scaleWindow),
          waypoints: geometry?.waypoints.map((p) => ({ ...p, time: p.time * timeScale })),
          excursions: [...excursions, ...(geometry?.excursions ?? [])].map(scaleWindow),
        },
        module,
      )
      const [source, edited] = audit.results.filter((r) => r.excursion)
      const rangesMm = { reference: source.rangesMm!, window: edited.rangesMm! }
      const base = rangesMm.reference[axis],
        travelMm = rangesMm.window[axis]
      if (!i && !slowed && !refined) {
        if (base < 1e-6) throw Error('Reference excursion is too small to define a ratio')
        referenceMm = base
      }
      // Periodic interpolation preserves every reference knot but can shift
      // an extremum between knots. Compare both spans on the same delivery.
      if (base < 1e-6) {
        trials.push({
          ...attemptRate,
          ...(slowed && { timeScale }),
          fade,
          gain,
          referenceMm: base,
          rangesMm,
          ratio: null,
          travelMm,
          passed: false,
          reason: 'reference too small',
        })
        continue
      }
      const measured = travelMm / base
      const reason =
        !smooth && Math.abs(base - referenceMm) > 1e-6
          ? 'reference changed'
          : Math.abs(measured - ratio) > tolerance
            ? 'ratio'
            : !audit.passed
              ? 'geometry'
              : undefined
      const trial: Attempt = {
        ...attemptRate,
        ...(slowed && { timeScale }),
        fade,
        gain,
        ratio: measured,
        rangesMm,
        referenceMm: base,
        travelMm,
        passed: !reason,
        ...(reason && { reason }),
      }
      trials.push(trial)
      measurements.set(trial, motionSummary(audit))
      if (reason) continue
      if (settings.compare) {
        original ??= await glb(evaluate(scene), {
          ...originalOptions,
          motion: smooth ? { fps: solveRate } : motion,
        })
        trial.comparison = await compareGlbMotion(
          original,
          bytes,
          { ...settings.compare, timeScale },
          module,
        )
        if (!trial.comparison.passed) {
          trial.passed = false
          trial.reason = 'comparison'
          if (slowed || refined) continue
          if (
            settings.retryWithoutFade &&
            fade > 0 &&
            gain !== 1 &&
            trial.comparison.results.some(
              (r) => r.failures && r.mode !== 'basis' && r.start < window.end && r.end > window.start,
            )
          ) {
            fade = 0
            restart = trials.length
            retryGain = gain
          }
          continue
        }
      }
      if (support) {
        const report = await observe(bytes)
        if (report.rejectedAt) trial.rejectedAt = report.rejectedAt
        trial.observations = report.observations
        if (report.sweep) trial.sweep = report.sweep
        if (!report.passed) {
          trial.passed = false
          trial.reason = 'support'
          if (!slowed && !refined) {
            for (const rate of higherRates) queue.push({ fps: rate, timeScale: 1 })
            for (const scale of scales) queue.push({ fps, timeScale: scale })
          }
          continue
        }
      }
      let view
      if (visibility) {
        const sample = stageSampler(frame.scene)
        view = await auditGlbVisibility(bytes, visibility, module, (t) => sample(t).camera)
        if (!view.passed) {
          trial.reason = 'visibility'
          trial.passed = false
          continue
        }
      }
      return {
        summary: summary(trial),
        passed: true,
        bytes,
        audit,
        referenceMm: base,
        trials,
        options,
        sha256: audit.sha256,
        bestCamera: view?.bestIndex,
        changes: i || smooth || slowed ? { animation: frame.scene.animation! } : null,
      }
    }
  }
  // A retry may preserve the ratio but fix an earlier failure. Show the
  // remaining obstacle, not the comparison the retry already passed.
  const stages = ['ratio', 'geometry', 'comparison', 'support', 'visibility']
  const closest = [...measurements.keys()].sort(
    (a, b) =>
      Math.abs(a.ratio! - ratio) - Math.abs(b.ratio! - ratio) ||
      stages.indexOf(b.reason!) - stages.indexOf(a.reason!),
  )[0]
  return {
    summary: summary(closest ?? trials[0]),
    passed: false,
    bytes: null,
    audit: null,
    referenceMm,
    trials,
    options: originalOptions,
    changes: null,
  }
}
