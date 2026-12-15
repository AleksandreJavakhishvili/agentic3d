import { z } from 'zod'
import { openPhysics, solverSettings, withSolver } from '../physics.js'
import { evaluate } from '../scene.js'
import type { Scene } from '../types.js'
import { simulationTick } from '../motion.js'
import { refinementLevels } from './refinement.js'
import { ballisticSchema, watchBallistic } from './ballistic.js'

const candidate = solverSettings.pick({ backend: true, substeps: true, contactTiming: true })
export const ballisticTuning = z.strictObject({
  steps: simulationTick.min(1),
  watches: z
    .array(ballisticSchema)
    .min(1)
    .max(16)
    .describe('Every trajectory must pass for the same solver settings.'),
  alternatives: z
    .array(candidate)
    .min(1)
    .max(12)
    .optional()
    .describe('Try after the authored settings. The order breaks ties at equal substeps.'),
})

type Settings = z.input<typeof candidate>
type Result = ReturnType<ReturnType<typeof watchBallistic>['report']>
type Trial = {
  solver: Settings
  backend: string
  substeps: number
  contactTiming: 'entry' | null
  passed: boolean
  checks: Result[]
  error?: string
}

export async function tuneBallistic(scene: Scene, options: z.input<typeof ballisticTuning>) {
  const { steps, watches, alternatives } = ballisticTuning.parse(options)
  if (new Set(watches.map((w) => w.body)).size !== watches.length)
    throw Error('Duplicate ballistic body')
  const frame = evaluate(scene)
  const candidates: Settings[] =
    alternatives ??
    refinementLevels.flatMap((substeps) => [
      { backend: 'native' as const, substeps, contactTiming: null },
      { backend: 'native' as const, substeps, contactTiming: 'entry' as const },
      { backend: 'rapier' as const, substeps, contactTiming: null },
    ])
  const trials: Trial[] = []
  const seen = new Set<string>()
  let selected: number | null = null
  for (const solver of [{}, ...candidates]) {
    const physics = withSolver(frame.scene.physics, solver)
    const { backend, substeps = 1, contactTiming = null } = physics
    const key = JSON.stringify([backend, substeps, contactTiming])
    if (seen.has(key)) continue
    seen.add(key)
    const variant = { ...frame, scene: { ...frame.scene, physics } }
    const trial: Trial = { solver, backend, substeps, contactTiming, passed: false, checks: [] }
    try {
      const world = await openPhysics(variant)
      try {
        const refs = watches.map((w) => watchBallistic(variant, world, w))
        for (let tick = 1; tick <= steps; tick++) {
          world.step()
          for (const ref of refs) ref.inspect(tick)
        }
        trial.checks = refs.map((ref) => ref.report())
        trial.passed = trial.checks.every((r) => r.passed)
      } finally {
        world.free()
      }
    } catch (error) {
      if (!trials.length) throw error
      trial.error = String(error)
    }
    if (trial.passed && (selected === null || substeps < trials[selected].substeps))
      selected = trials.length
    trials.push(trial)
  }
  return {
    steps,
    trials,
    selected,
    changes: selected === null || selected === 0 ? null : { solver: trials[selected].solver },
  }
}
