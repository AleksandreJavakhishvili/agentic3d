import { windows } from '../game/action-variants.js'
import { comparedRange, prepareRange, compareActions, maxTickShift } from '../game/action-comparison.js'
import { z } from 'zod'
import { SignalLog, maxSignalShift } from '../game/signals.js'
import { recording } from '../game/inputs.js'
import { traceGame } from '../game/trace.js'
import { simulationOverrides, simulationScene, simulationTick } from '../motion.js'
import { bodyMasses, simulate, solverSettings, withMasses, withSolver } from '../physics.js'
import { totalTicks } from '../recording.js'
import { evaluate } from '../scene.js'
import type { Frame, Scene } from '../types.js'
import { freeHingeSchema } from './free-hinge.js'
import { freeSliderSchema } from './free-slider.js'

const loadCase = z.strictObject({
  steps: simulationTick.min(1),
  massesKg: bodyMasses.optional(),
  forces: simulationOverrides.forces,
  impulses: simulationOverrides.impulses,
})
const driveRange = comparedRange.extend({
  checkMotion: z
    .boolean()
    .optional()
    .describe(
      'Check drive and fixed-link limits on every retimed replay, including the current solver.',
    ),
})
const common = {
  maxGapMm: z
    .number()
    .nonnegative()
    .optional()
    .describe('Maximum fixed attachment gap in mm. Enables fixed attachments.'),
  maxRotationRad: z
    .number()
    .nonnegative()
    .optional()
    .describe('Maximum fixed attachment rotation error in radians. Enables fixed attachments.'),
  cases: z
    .array(
      z.union([
        loadCase,
        recording.extend({
          requireWin: z
            .boolean()
            .optional()
            .describe(
              'Require a win on this replay and every tested retiming, after the retimed action is delivered.',
            ),
          massesKg: bodyMasses.optional(),
          actionRange: driveRange.optional(),
        }),
      ]),
    )
    .min(1)
    .max(8),
  alternatives: z.array(solverSettings).min(1).max(12).optional(),
  maxSignalShift,
  maxTickShift,
  crossing: z.enum(['match', 'required', 'ignore']).default('match'),
}

export const sliderTuning = z.strictObject({
  ...common,
  freeSlider: freeSliderSchema,
  maxTravelMm: z.number().nonnegative().default(0.001),
  maxSpeedMmS: z.number().nonnegative().default(0.01),
})
export const hingeTuning = z.strictObject({
  ...common,
  freeHinge: freeHingeSchema,
  maxAngleRad: z.number().nonnegative().default(0.001),
  maxSpeedRadS: z.number().nonnegative().default(0.01),
})

type Request = z.output<z.ZodObject<typeof common>>
type Reports = Pick<Awaited<ReturnType<typeof simulate>>, 'freeSlider' | 'freeHinge'>
type Watch =
  { freeSlider: z.output<typeof freeSliderSchema> } | { freeHinge: z.output<typeof freeHingeSchema> }
type Assessment<T> = (reports: Reports, failures: string[]) => T
type Outcome = { tick: number; score: number; status: string }

function checkMotion<T>(reports: Reports, request: Request, assess: Assessment<T>, failures: string[]) {
  const reference = reports.freeSlider ?? reports.freeHinge
  if (!reference?.samples) throw Error('No measured drive motion')
  const { samples, expectedTick, actualTick, firstCrossingMismatch, assembly } = reference
  const metrics = assess(reports, failures)
  if (request.maxGapMm !== undefined || request.maxRotationRad !== undefined) {
    if (!assembly?.peakGapMm || !assembly.peakRotationRad)
      throw Error('Attachment limits require at least one fixed link')
    if (request.maxGapMm !== undefined && assembly.peakGapMm.value > request.maxGapMm)
      failures.push('gap')
    if (request.maxRotationRad !== undefined && assembly.peakRotationRad.value > request.maxRotationRad)
      failures.push('rotation')
  }
  if (request.crossing !== 'ignore' && firstCrossingMismatch) failures.push('crossing')
  if (request.crossing === 'required' && expectedTick === null) failures.push('unreached')
  return {
    samples,
    ...metrics,
    ...(assembly && {
      peakGapMm: assembly.peakGapMm,
      peakRotationRad: assembly.peakRotationRad,
      excludedJoints: assembly.excludedJoints,
    }),
    expectedTick,
    actualTick,
    firstCrossingMismatchTick: firstCrossingMismatch?.tick ?? null,
  }
}

function motionSweep<T>(watch: Watch, request: Request, assess: Assessment<T>) {
  const peaks: Record<string, { start: number; tick: number; value: number; joint?: string }> = {}
  const rejected = new Map<string, number[]>()
  let samples = 0
  function peak(name: string, start: number, tick: number, value: number, joint?: string) {
    if (!peaks[name] || peaks[name].value < value)
      peaks[name] = { start, tick, value, ...(joint && { joint }) }
  }
  return {
    watch,
    inspect(start: number, reports: Reports) {
      const failures: string[] = []
      const result = checkMotion(reports, request, assess, failures)
      samples += result.samples
      const { freeSlider: s, freeHinge: h } = reports
      for (const [name, p] of Object.entries({
        travelErrorMm: s?.peakTravelMm,
        speedErrorMmS: s?.peakSpeedMmS,
        angleErrorRad: h?.peakAngleRad,
        speedErrorRadS: h?.peakSpeedRadS,
      })) {
        if (p) peak(name, start, p.tick, p.absoluteError)
      }
      for (const [name, p] of Object.entries({
        gapMm: result.peakGapMm,
        rotationRad: result.peakRotationRad,
      })) {
        if (p) peak(name, start, p.tick, p.value, p.joint)
      }
      for (const reason of failures) {
        const starts = rejected.get(reason) ?? []
        starts.push(start)
        rejected.set(reason, starts)
      }
      return failures
    },
    report() {
      return {
        samples,
        peaks,
        failedStarts: Object.fromEntries(
          [...rejected].map(([reason, starts]) => [reason, windows(starts)]),
        ),
      }
    },
  }
}

function auditRange(c: Request['cases'][number]) {
  return 'inputs' in c && !!(c.requireWin || c.actionRange?.checkMotion)
}

function caseScene(scene: Scene, c: Request['cases'][number]) {
  const variant = 'inputs' in c ? scene : simulationScene(scene, c)
  return c.massesKg ? { ...variant, physics: withMasses(variant.physics, c.massesKg) } : variant
}

async function measure<T>(
  watch: Watch,
  assess: Assessment<T>,
  frame: Frame,
  c: Request['cases'][number],
  request: Request,
  baseline?: Outcome,
  baselineSignals?: SignalLog,
  comparison?: { original: Frame; range: ReturnType<typeof prepareRange> },
) {
  const requireWin = 'inputs' in c && c.requireWin
  const sweep =
    'inputs' in c && c.actionRange?.checkMotion ? motionSweep(watch, request, assess) : undefined
  let reports: Reports, outcome: Outcome | undefined
  let actionComparison: Awaited<ReturnType<typeof compareActions>> | undefined
  let signalComparison: ReturnType<SignalLog['compare']> | undefined
  if ('inputs' in c) {
    const log = baseline && baselineSignals ? new SignalLog() : baselineSignals
    const trace = await traceGame(
      frame,
      {
        inputs: c.inputs,
        stride: totalTicks(c.inputs),
        offset: 0,
        limit: 1,
        ...watch,
      },
      undefined,
      log,
    )
    if (baseline && baselineSignals && log && request.maxSignalShift !== undefined)
      signalComparison = baselineSignals.compare(log, request.maxSignalShift)
    const { tick, score, status } = trace.samples.at(-1)!
    outcome = { tick, score, status }
    reports = trace
    if (comparison)
      actionComparison = await compareActions(
        baseline ? comparison.original : undefined,
        frame,
        comparison.range,
        { ...request, requireWin },
        sweep,
      )
  } else {
    reports = await simulate(frame, c.steps, c.steps, watch)
  }
  const failures: string[] = []
  if (requireWin && outcome?.status !== 'won') failures.push('win')
  if (actionComparison && !actionComparison.matched) failures.push('actionRange')
  if (signalComparison && !signalComparison.matched) failures.push('signals')
  const motion = checkMotion(reports, request, assess, failures)
  if (baseline && (baseline.status !== outcome?.status || baseline.score !== outcome.score))
    failures.push('outcome')
  if (
    baseline &&
    outcome &&
    request.maxTickShift !== undefined &&
    Math.abs(baseline.tick - outcome.tick) > request.maxTickShift
  )
    failures.push('timing')
  const replay = actionComparison?.replay
  return {
    ...motion,
    ...(c.massesKg && { massesKg: c.massesKg }),
    ...(sweep && { motionSweep: sweep.report() }),
    outcome,
    ...(signalComparison && { signalComparison }),
    ...(actionComparison && {
      actionComparison: {
        ...actionComparison,
        replay: replay && {
          ...replay,
          ...(c.massesKg && { massesKg: c.massesKg }),
          ...(requireWin && { requireWin }),
        },
      },
    }),
    failures,
  }
}

function loadOptions(request: Request) {
  return {
    loads: 'scheduled' as const,
    ...((request.maxGapMm !== undefined || request.maxRotationRad !== undefined) && {
      attachments: 'fixed' as const,
    }),
  }
}

export async function tuneSlider(scene: Scene, input: z.input<typeof sliderTuning>) {
  const request = sliderTuning.parse(input)
  const freeSlider = { ...request.freeSlider, ...loadOptions(request) }
  return tune(scene, request, { freeSlider }, ({ freeSlider: r }, failures) => {
    if (!r?.peakTravelMm || !r.peakSpeedMmS) throw Error('No measured slider motion')
    const travelErrorMm = r.peakTravelMm.absoluteError
    const speedErrorMmS = r.peakSpeedMmS.absoluteError
    if (!(travelErrorMm <= request.maxTravelMm)) failures.push('travel')
    if (!(speedErrorMmS <= request.maxSpeedMmS)) failures.push('speed')
    return { travelErrorMm, speedErrorMmS, massKg: r.massKg }
  })
}

export async function tuneHinge(scene: Scene, input: z.input<typeof hingeTuning>) {
  const request = hingeTuning.parse(input)
  const freeHinge = { ...request.freeHinge, ...loadOptions(request) }
  return tune(scene, request, { freeHinge }, ({ freeHinge: r }, failures) => {
    if (!r?.peakAngleRad || !r.peakSpeedRadS) throw Error('No measured hinge motion')
    const angleErrorRad = r.peakAngleRad.absoluteError
    const speedErrorRadS = r.peakSpeedRadS.absoluteError
    if (!(angleErrorRad <= request.maxAngleRad)) failures.push('angle')
    if (!(speedErrorRadS <= request.maxSpeedRadS)) failures.push('speed')
    if (r.firstAmbiguousTick !== null) failures.push('ambiguous')
    return {
      angleErrorRad,
      speedErrorRadS,
      firstAmbiguousTick: r.firstAmbiguousTick,
      inertiaKgMm2: r.inertiaKgMm2,
      numericalTicks: r.numericalTicks,
    }
  })
}

async function tune<T>(scene: Scene, request: Request, watch: Watch, assess: Assessment<T>) {
  const joint = 'freeHinge' in watch ? watch.freeHinge.joint : watch.freeSlider.joint
  const alternatives: z.input<typeof solverSettings>[] = request.alternatives ?? [
    { backend: 'native', predictTravel: { [joint]: 'exponential' } },
    { backend: 'rapier', predictTravel: { [joint]: false } },
    { backend: 'native', predictTravel: { [joint]: false } },
  ]
  const ranges = request.cases.map((c) =>
    'inputs' in c && c.actionRange ? prepareRange(c.inputs, c.actionRange) : undefined,
  )
  const ticks = request.cases.reduce((sum, c, i) => {
    const count = 'inputs' in c ? totalTicks(c.inputs) : c.steps
    if (!count) throw Error('Empty drive replay')
    const audit = auditRange(c) ? 1 : 0
    const pairedRuns = (ranges[i]?.starts.length ?? 0) * (2 * alternatives.length + audit)
    return sum + count * (1 + alternatives.length + pairedRuns)
  }, 0)
  if (ticks > 240000) throw Error('Drive tuning exceeds 240000 ticks')
  // Keep every solver and retimed baseline on the same temporary payload.
  const originals = ranges.map((range, i) =>
    range ? evaluate(caseScene(scene, request.cases[i])) : undefined,
  )
  type Measurement = ReturnType<typeof measure<T>> extends Promise<infer M> ? M : never
  const trials: {
    solver: z.input<typeof solverSettings>
    backend: string
    substeps: number
    passed: boolean
    cases: Measurement[]
    error?: string
  }[] = []
  const logs = request.cases.map((c) =>
    'inputs' in c && request.maxSignalShift !== undefined ? new SignalLog() : undefined,
  )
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
        physics.contactTiming,
        Object.entries(physics.joints ?? {}).map(([id, j]) => [
          id,
          'motor' in j && j.motor && 'velocity' in j.motor ? (j.motor.predictTravel ?? false) : false,
        ]),
      ])
      if (seen.has(key)) continue
      seen.add(key)
      for (const [i, c] of request.cases.entries()) {
        const range = ranges[i]
        const original = originals[i]
        cases.push(
          await measure(
            watch,
            assess,
            !trials.length && original ? original : evaluate(caseScene({ ...scene, physics }, c)),
            c,
            request,
            trials[0]?.cases[i].outcome,
            logs[i],
            range && original && (trials.length || auditRange(c)) ? { original, range } : undefined,
          ),
        )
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
