import { gameVariant } from './compare.js'
import { bodyMasses, physicsEngineSchema, solverSettings, withMasses } from '../physics.js'
import { z } from 'zod'
import type { Frame } from '../types.js'
import { totalTicks } from '../recording.js'
import { inputSchema } from './inputs.js'
import { actionRange, actionVariants, windows } from './action-variants.js'
import { createSession, runInputs } from './session.js'

export const actionTiming = z.strictObject({
  inputs: inputSchema,
  ...actionRange.shape,
  rule: z.int().nonnegative().optional().describe('Target a fired zero-based rule instead of winning.'),
  payloads: z
    .array(bodyMasses)
    .max(8)
    .optional()
    .describe(
      'Additional mass overrides in kg. Test each alongside the authored masses on every solver and resolution.',
    ),
  backends: z
    .array(physicsEngineSchema)
    .max(2)
    .optional()
    .describe('Also require success on these backends at every requested resolution.'),
  substeps: z
    .array(solverSettings.shape.substeps.unwrap())
    .max(8)
    .optional()
    .describe('Additional physics resolutions to check alongside the authored one.'),
})

async function trial(
  frame: Frame,
  inputs: z.output<typeof inputSchema>,
  rule: number | undefined,
  start: number,
) {
  let fired: number | undefined
  const session = await createSession(
    frame,
    rule === undefined
      ? undefined
      : {
          event() {},
          rule(tick, index, decision) {
            if (index === rule && decision === 'fired' && tick >= start) fired ??= tick
          },
        },
  )
  try {
    runInputs(session, inputs)
    const { ticks, status, score } = session.outcome()
    const hit =
      rule === undefined ? (status === 'won' && ticks >= start ? ticks : null) : (fired ?? null)
    return { ticks, status, score, hit }
  } finally {
    session.free()
  }
}

export async function timeAction(frame: Frame, options: z.input<typeof actionTiming>) {
  const {
    inputs,
    from,
    through,
    hold,
    rule,
    press,
    substeps,
    backends,
    payloads = [],
  } = actionTiming.parse(options)
  const { game, physics } = frame.scene
  if (!physics || !game || !('mode' in game) || game.mode !== 'sandbox')
    throw Error('Expected sandbox game')
  if (rule !== undefined && rule >= game.rules.length) throw Error('Unknown rule ' + rule)
  const length = totalTicks(inputs)
  const variants = actionVariants(inputs, { from, through, hold, press })
  const levels = [...new Set([physics.substeps ?? 1, ...(substeps ?? [])])]
  const engines = [...new Set([physics.backend, ...(backends ?? [])])]
  const trials = through - from + 2 // include the control recording
  if (trials * length * levels.length * engines.length * (1 + payloads.length) > 240000)
    throw Error('Action search exceeds 256 candidates or 240000 replay ticks')
  const baseline = variants.control()
  const runs = [undefined, ...payloads].flatMap((massesKg) => {
    const loaded = massesKg
      ? { ...frame, scene: { ...frame.scene, physics: withMasses(physics, massesKg) } }
      : frame
    return engines.flatMap((backend) =>
      levels.map((substeps) => ({
        ...gameVariant(loaded, { backend, substeps }),
        massesKg,
        hits: new Map<number, Awaited<ReturnType<typeof trial>>>(),
      })),
    )
  })
  const controls: Awaited<ReturnType<typeof trial>>[] = []
  for (const r of runs) controls.push(await trial(r.frame, baseline.inputs, rule, 1))
  const common: number[] = []
  for (const start of variants.starts) {
    const candidate = variants.at(start)
    for (const run of runs) {
      const outcome = await trial(run.frame, candidate.inputs, rule, start)
      if (outcome.hit !== null) run.hits.set(start, outcome)
    }
    if (runs.every((r) => r.hits.has(start))) common.push(start)
  }
  const shared = windows(common)
  const widest = shared.reduce<(typeof shared)[number] | undefined>(
    (best, r) => (!best || r.through - r.from > best.through - best.from ? r : best),
    undefined,
  )
  const selected = widest ? Math.floor((widest.from + widest.through) / 2) : null
  return {
    shared,
    conflicts: variants.conflicts,
    tested: variants.starts.length,
    levels: runs.map((r, i) => ({
      backend: r.backend,
      substeps: r.substeps,
      ...(r.massesKg && { massesKg: r.massesKg }),
      baseline: controls[i],
      successful: windows([...r.hits.keys()]),
      selected: selected === null ? null : r.hits.get(selected)!,
    })),
    selected,
    replay: selected === null ? null : variants.at(selected),
  }
}
