import { z } from 'zod'
import { recording } from '../game/inputs.js'
import { traceGame } from '../game/trace.js'
import { simulationOverrides, simulationScene, simulationTick } from '../motion.js'
import { simulate, solverSettings, withSolver } from '../physics.js'
import { totalTicks } from '../recording.js'
import { evaluate } from '../scene.js'
import type { Scene } from '../types.js'
import { freeSliderSchema } from './free-slider.js'

const loadCase = z.strictObject({
  steps: simulationTick.min(1),
  forces: simulationOverrides.forces,
  impulses: simulationOverrides.impulses,
})
export const sliderTuning = z.strictObject({
  freeSlider: freeSliderSchema,
  cases: z
    .array(z.union([loadCase, recording]))
    .min(1)
    .max(8),
  alternatives: z.array(solverSettings).min(1).max(12).optional(),
  maxTravelMm: z.number().nonnegative().default(0.001),
  maxSpeedMmS: z.number().nonnegative().default(0.01),
  maxTickShift: z
    .int()
    .nonnegative()
    .optional()
    .describe('Maximum absolute shift in the last replay tick relative to the current solver'),
  crossing: z.enum(['match', 'required', 'ignore']).default('match'),
})

type Request = z.output<typeof sliderTuning>
type Outcome = { tick: number; score: number; status: string }

async function measure(scene: Scene, c: Request['cases'][number], request: Request, baseline?: Outcome) {
  const freeSlider = { ...request.freeSlider, loads: 'scheduled' as const }
  let reference, outcome: Outcome | undefined
  if ('inputs' in c) {
    const trace = await traceGame(evaluate(scene), {
      inputs: c.inputs,
      stride: totalTicks(c.inputs),
      offset: 0,
      limit: 1,
      freeSlider,
    })
    const { tick, score, status } = trace.samples.at(-1)!
    outcome = { tick, score, status }
    reference = trace.freeSlider
  } else {
    const result = await simulate(evaluate(simulationScene(scene, c)), c.steps, c.steps, { freeSlider })
    reference = result.freeSlider
  }
  if (!reference?.peakTravelMm || !reference.peakSpeedMmS) throw Error('No measured slider motion')
  const { samples, expectedTick, actualTick, firstCrossingMismatch, peakTravelMm, peakSpeedMmS } =
    reference
  const travelErrorMm = peakTravelMm.absoluteError
  const speedErrorMmS = peakSpeedMmS.absoluteError
  const failures: string[] = []
  if (!(travelErrorMm <= request.maxTravelMm)) failures.push('travel')
  if (!(speedErrorMmS <= request.maxSpeedMmS)) failures.push('speed')
  if (request.crossing !== 'ignore' && firstCrossingMismatch) failures.push('crossing')
  if (request.crossing === 'required' && expectedTick === null) failures.push('unreached')
  if (baseline && (baseline.status !== outcome?.status || baseline.score !== outcome.score))
    failures.push('outcome')
  if (
    baseline &&
    outcome &&
    request.maxTickShift !== undefined &&
    Math.abs(baseline.tick - outcome.tick) > request.maxTickShift
  )
    failures.push('timing')
  return {
    samples,
    travelErrorMm,
    speedErrorMmS,
    expectedTick,
    actualTick,
    firstCrossingMismatchTick: firstCrossingMismatch?.tick ?? null,
    outcome,
    failures,
  }
}

export async function tuneSlider(scene: Scene, input: z.input<typeof sliderTuning>) {
  const request = sliderTuning.parse(input)
  const joint = request.freeSlider.joint
  const alternatives: z.input<typeof solverSettings>[] = request.alternatives ?? [
    { backend: 'native', predictTravel: { [joint]: 'exponential' } },
    { backend: 'rapier', predictTravel: { [joint]: false } },
    { backend: 'native', predictTravel: { [joint]: false } },
  ]
  const ticks = request.cases.reduce((sum, c) => {
    const count = 'inputs' in c ? totalTicks(c.inputs) : c.steps
    if (!count) throw Error('Empty slider replay')
    return sum + count
  }, 0)
  if (ticks * (1 + alternatives.length) > 240000) throw Error('Slider tuning exceeds 240000 ticks')
  type Measurement = Awaited<ReturnType<typeof measure>>
  const trials: {
    solver: z.input<typeof solverSettings>
    backend: string
    substeps: number
    passed: boolean
    cases: Measurement[]
    error?: string
  }[] = []
  const seen = new Set<string>()
  let selected: number | null = null
  for (const solver of [{}, ...alternatives]) {
    const cases: Measurement[] = []
    const backend = solver.backend ?? scene.physics?.backend ?? 'rapier'
    const substeps = solver.substeps ?? scene.physics?.substeps ?? 1
    try {
      const physics = withSolver(scene.physics, solver)
      const key = JSON.stringify([
        backend,
        substeps,
        Object.entries(physics.joints ?? {}).map(([id, j]) => [
          id,
          'motor' in j && j.motor && 'velocity' in j.motor ? (j.motor.predictTravel ?? false) : false,
        ]),
      ])
      if (seen.has(key)) continue
      seen.add(key)
      for (const [i, c] of request.cases.entries()) {
        cases.push(await measure({ ...scene, physics }, c, request, trials[0]?.cases[i].outcome))
      }
      const passed = cases.every((c) => !c.failures.length)
      if (passed && (selected === null || substeps < trials[selected].substeps)) selected = trials.length
      trials.push({ solver, backend, substeps, passed, cases })
    } catch (error) {
      if (!trials.length) throw error
      trials.push({ solver, backend, substeps, cases, passed: false, error: String(error) })
    }
  }
  return {
    trials,
    selected,
    changes: selected === null || selected === 0 ? null : { solver: trials[selected].solver },
  }
}
