import { delayTime, timeWindow } from './animation-clock.js'
import { z } from 'zod'
import { animationSchema } from './animation.js'
import { balanceMotionShape, fitBalance } from './balance-motion.js'
import { optimizeMotion, optimizeMotionShape } from './optimize-motion.js'
import { evaluate, patch } from './scene.js'
import { sampleTimes } from './clip.js'
import { auditSupport, glbSupportShape } from './support-audit.js'
import type { Scene } from './types.js'

export const balanceExportShape = {
  root: balanceMotionShape.root.optional(),
  maxShiftMm: balanceMotionShape.maxShiftMm.optional(),
  timeWindow: z
    .union([timeWindow, z.strictObject({ failureRadius: z.number().positive() })])
    .optional()
    .describe(
      'Stretch only this interval in original playback seconds, or center a window on the first failed source support sample, falling back to playback. Outside the interval motion keeps its original pace.',
    ),
  timeScales: z
    .array(z.number().gt(1))
    .max(15)
    .default([])
    .describe(
      'Retry longer durations in ascending order after the original. Scale the full clip or the selected window and remap pin intervals. Omit root and maxShiftMm together to preserve poses.',
    ),
  sourceHz: glbSupportShape.hz.describe('Uniform source samples per second across the full animation.'),
  refineStep: balanceMotionShape.refineStep,
  support: optimizeMotionShape.support.unwrap(),
  trajectory: optimizeMotionShape.trajectory,
  gaps: optimizeMotionShape.gaps,
  selfContact: optimizeMotionShape.selfContact,
  maxRefinements: optimizeMotionShape.maxRefinements,
  candidates: optimizeMotionShape.candidates,
  reservesMm: z
    .array(z.number().positive())
    .max(7)
    .default([])
    .describe(
      'Additional source edge margins to try in ascending order if the nominal fit fails playback.',
    ),
}
const schema = z.strictObject(balanceExportShape)

// Always scale from the authored clock. Repeated multiplication can drift
// contact endpoints away from corresponding keys and spline controls.
type Window = z.infer<typeof timeWindow>
function makeDelay(window: Window, factor: number) {
  return { ...window, extra: (window.end - window.start) * (factor - 1) }
}
export function retimeAnimation(scene: Scene, factor: number, window?: Window) {
  if (!scene.animation || !Number.isFinite(factor) || factor <= 0)
    throw Error('Expected animation and positive duration factor')
  if (scene.physics) throw Error('Retiming requires authored animation without a simulation clock')
  if (window && (timeWindow.parse(window).end > scene.animation.duration || factor < 1))
    throw Error('A local slowdown requires an interval inside the clip and a factor of at least one')
  if (factor === 1) return scene
  const animation = structuredClone(scene.animation)
  if (window) {
    const delay = makeDelay(window, factor)
    animation.timing ??= { sourceDuration: animation.duration, delays: [] }
    animation.timing.delays.push(delay)
    animation.duration = delayTime(animation.duration, delay)
  } else {
    animation.duration *= factor
    for (const track of animation.tracks) for (const key of track.keys) key.time *= factor
    if (animation.timing) {
      animation.timing.sourceDuration *= factor
      for (const d of animation.timing.delays) {
        d.start *= factor
        d.end *= factor
        d.extra *= factor
      }
    }
  }
  return patch(scene, { animation: animationSchema.parse(animation) })
}

export async function balanceExport(scene: Scene, input: z.input<typeof schema>) {
  const {
    root,
    maxShiftMm,
    sourceHz,
    refineStep,
    support,
    trajectory,
    gaps,
    selfContact,
    maxRefinements,
    candidates,
    reservesMm,
    timeScales,
    timeWindow: requested,
  } = schema.parse(input)
  if ((root === undefined) !== (maxShiftMm === undefined))
    throw Error('Supply root and maxShiftMm together')
  if (!root && reservesMm.length) throw Error('Extra margins require a root correction')
  const animation = scene.animation
  if (!animation) throw Error('Expected an authored animation')
  const { rates, ...checks } = support
  const scales = [1, ...new Set(timeScales.sort((a, b) => a - b))]
  const reserves = [0, ...new Set(reservesMm.sort((a, b) => a - b))]
  if (requested && !timeScales.length) throw Error('Supply timeScales for a timing window')
  let window = requested && 'start' in requested ? requested : undefined
  if (window && window.end > animation.duration) throw Error('Time window exceeds clip duration')
  function centerOn(sample: number) {
    if (!window && requested && 'failureRadius' in requested) {
      window = {
        start: Math.max(0, sample - requested.failureRadius),
        end: Math.min(animation!.duration, sample + requested.failureRadius),
      }
    }
  }
  const attempts = []
  for (const timeScale of scales) {
    if (timeScale !== 1 && requested && !window) break
    const interval = timeScale !== 1 ? window : undefined
    const delay = interval && makeDelay(interval, timeScale)
    const mapTime = (t: number) => (delay ? delayTime(t, delay) : t * timeScale)
    const duration = mapTime(animation.duration)
    if (duration > 60 || duration * sourceHz > 599)
      throw Error('Expected an animation through 60 seconds with at most 600 source samples')
    const timed = timeScale === 1 ? scene : retimeAnimation(scene, timeScale, interval)
    const times = sampleTimes(duration, sourceHz)
    if (times.length < 3) throw Error('Choose at least three source samples')
    const path = trajectory && {
      ...trajectory,
      pins: trajectory.pins?.map((pin) => ({
        ...pin,
        start: mapTime(pin.start),
        end: mapTime(pin.end),
      })),
    }
    for (const reserveMm of reserves) {
      const grid = { ...checks, times, summaryOnly: true, review: false }
      let changes = timeScale === 1 ? null : { animation: timed.animation! }
      let status: Awaited<ReturnType<typeof fitBalance>>['status']
      let before: Awaited<ReturnType<typeof auditSupport>>
      let refined: typeof before | undefined
      if (root && maxShiftMm !== undefined) {
        const fit = await fitBalance(timed, {
          ...checks,
          root,
          maxShiftMm,
          mode: 'keys',
          times,
          refineStep,
          minMargin: checks.minMargin + reserveMm,
        })
        before = fit.before
        refined = fit.refinedBefore
        status = fit.status
        if (fit.status === 'corrected') changes = fit.changes
      } else {
        before = await auditSupport(timed, grid)
        refined = refineStep ? await auditSupport(timed, { ...grid, maxStep: refineStep }) : undefined
        status = before.passed && (!refined || refined.passed) ? 'balanced' : 'rejected'
      }
      const failure = [...before.timeline, ...(refined?.timeline ?? [])]
        .filter((row) => row.failures.length)
        .sort((a, b) => a.sample - b.sample)[0]
      if (failure && timeScale === 1 && reserveMm === 0) centerOn(failure.sample)
      const source = {
        ...(interval && { timeWindow: interval }),
        timeScale,
        duration,
        reserveMm,
        status,
        sourceFailures: before.failures,
        firstFailure: failure?.sample ?? null,
        reasons: failure?.failures ?? [],
        refinedFailures: refined?.failures,
      }
      if (status !== 'corrected' && status !== 'balanced') {
        attempts.push(source)
        continue
      }
      const candidate = evaluate(changes ? patch(scene, changes) : scene)
      const delivery = await optimizeMotion(candidate, {
        support: { ...checks, rates },
        trajectory: path,
        gaps,
        selfContact,
        maxRefinements,
        candidates,
      })
      if (!delivery.selected && timeScale === 1 && reserveMm === 0 && !window) {
        const failures = delivery.results.flatMap((r) =>
          'observations' in r
            ? r.observations.flatMap((o) => (o.firstFailure === null ? [] : [o.firstFailure]))
            : [],
        )
        if (failures.length) centerOn(Math.min(...failures))
      }
      attempts.push({
        ...source,
        results: delivery.results,
        ...(delivery.sourceFailure && { sourceFailure: delivery.sourceFailure }),
      })
      if (delivery.selected)
        return {
          passed: true,
          selected: {
            ...delivery.selected,
            ...(interval && { timeWindow: interval }),
            timeScale,
            duration,
            ...(path?.pins && { pins: path.pins }),
          },
          changes,
          attempts,
        }
    }
  }
  return { passed: false, selected: null, changes: null, attempts }
}
