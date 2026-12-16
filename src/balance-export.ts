import { z } from 'zod'
import { balanceMotionShape, fitBalance } from './balance-motion.js'
import { optimizeMotion, optimizeMotionShape } from './optimize-motion.js'
import { evaluate, patch } from './scene.js'
import { sampleTimes } from './clip.js'
import { glbSupportShape } from './support-audit.js'
import type { Scene } from './types.js'

export const balanceExportShape = {
  root: balanceMotionShape.root,
  maxShiftMm: balanceMotionShape.maxShiftMm,
  sourceHz: glbSupportShape.hz.describe('Uniform source samples per second across the full animation.'),
  refineStep: balanceMotionShape.refineStep,
  support: optimizeMotionShape.support.unwrap(),
  trajectory: optimizeMotionShape.trajectory,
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

// A sampled export can have higher apparent acceleration than its source.
// Refit from the original on each attempt. Never loosen the playback gate.
export async function balanceExport(scene: Scene, input: z.input<typeof schema>) {
  const { root, maxShiftMm, sourceHz, refineStep, support, trajectory, candidates, reservesMm } =
    schema.parse(input)
  const duration = scene.animation?.duration
  if (!duration || duration > 60 || duration * sourceHz > 599)
    throw Error('Expected an animation through 60 seconds with at most 600 source samples')
  const { rates, ...checks } = support
  const times = sampleTimes(duration, sourceHz)
  if (times.length < 3) throw Error('Choose at least three source samples')
  const attempts = []
  for (const reserveMm of [0, ...new Set(reservesMm.sort((a, b) => a - b))]) {
    const fit = await fitBalance(scene, {
      ...checks,
      root,
      maxShiftMm,
      mode: 'keys',
      times,
      refineStep,
      minMargin: checks.minMargin + reserveMm,
    })
    const source = { reserveMm, status: fit.status, sourceFailures: fit.before.failures }
    if (fit.status !== 'corrected' && fit.status !== 'balanced') {
      attempts.push(source)
      continue
    }
    const changes = fit.status === 'corrected' ? fit.changes : null
    const candidate = evaluate(changes ? patch(scene, changes) : scene)
    const delivery = await optimizeMotion(candidate, {
      support: { ...checks, rates },
      trajectory,
      candidates,
    })
    attempts.push({ ...source, results: delivery.results })
    if (delivery.selected) return { passed: true, selected: delivery.selected, changes, attempts }
  }
  return { passed: false, selected: null, changes: null, attempts }
}
