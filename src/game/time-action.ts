import { gameVariant } from './compare.js'
import { physicsEngineSchema, solverSettings } from '../physics.js'
import { z } from 'zod'
import type { Frame } from '../types.js'
import { maxTicks, totalTicks } from '../recording.js'
import { createRecorder, inputSchema, inputTicks, type Input } from './inputs.js'
import { createSession, runInputs } from './session.js'

const tick = z.int().min(1).max(maxTicks)
export const actionTiming = z.strictObject({
  inputs: inputSchema,
  from: tick.describe('First candidate press tick, starting at 1.'),
  through: tick.describe('Last candidate press tick, inclusive.'),
  press: tick
    .optional()
    .describe(
      'One-based existing press to replace. Required for multiple presses. If none are recorded a press is inserted.',
    ),
  hold: tick
    .default(1)
    .describe('Duration in ticks of the new press. Axes and other presses stay fixed.'),
  rule: z.int().nonnegative().optional().describe('Target a fired zero-based rule instead of winning.'),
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

function windows(ticks: number[]) {
  const ranges: { from: number; through: number }[] = []
  for (const tick of ticks) {
    const last = ranges.at(-1)
    if (last && last.through + 1 === tick) last.through = tick
    else ranges.push({ from: tick, through: tick })
  }
  return ranges
}

// Expand runs only once. A held button can span axes changes and adjacent runs.
function actionTrack(inputs: z.output<typeof inputSchema>, press?: number) {
  const track = [...inputTicks(inputs)]
  const starts = track.flatMap((v, i) => (v.action && !track[i - 1]?.action ? [i] : []))
  if (press === undefined && starts.length > 1) throw Error('Select which press to replace')
  const index = starts[(press ?? 1) - 1]
  if (press !== undefined && index === undefined) throw Error('Unknown action press')
  if (index !== undefined) {
    for (let i = index; track[i]?.action; i++) track[i] = { ...track[i], action: false }
  }
  return track
}

function recording(track: Input[], start: number, hold: number) {
  const recorder = createRecorder()
  for (const [i, axes] of track.entries()) {
    const pressed = i + 1 >= start && i + 1 < start + hold
    recorder.append(pressed ? { ...axes, action: true } : axes)
  }
  return recorder.snapshot()
}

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
  const { inputs, from, through, hold, rule, press, substeps, backends } = actionTiming.parse(options)
  const { game, physics } = frame.scene
  if (!physics || !game || !('mode' in game) || game.mode !== 'sandbox')
    throw Error('Expected sandbox game')
  if (rule !== undefined && rule >= game.rules.length) throw Error('Unknown rule ' + rule)
  const length = totalTicks(inputs)
  if (through < from || through + hold - 1 > length) throw Error('Action range must fit the recording')
  const levels = [...new Set([physics.substeps ?? 1, ...(substeps ?? [])])]
  const engines = [...new Set([physics.backend, ...(backends ?? [])])]
  const trials = through - from + 2 // include the control recording
  if (trials > 257 || trials * length * levels.length * engines.length > 240000)
    throw Error('Action search exceeds 256 candidates or 240000 replay ticks')
  const track = actionTrack(inputs, press)
  const baseline = recording(track, 0, 0)
  const runs = engines.flatMap((backend) =>
    levels.map((substeps) => ({
      ...gameVariant(frame, { backend, substeps }),
      hits: new Map<number, Awaited<ReturnType<typeof trial>>>(),
    })),
  )
  const controls: Awaited<ReturnType<typeof trial>>[] = []
  for (const r of runs) controls.push(await trial(r.frame, baseline.inputs, rule, 1))
  const common: number[] = [],
    conflicts: number[] = []
  for (let start = from; start <= through; start++) {
    // Require one released tick between separate presses.
    if (track.slice(Math.max(0, start - 2), start + hold).some((v) => v.action)) {
      conflicts.push(start)
      continue
    }
    const candidate = recording(track, start, hold)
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
    conflicts: windows(conflicts),
    tested: through - from + 1 - conflicts.length,
    levels: runs.map((r, i) => ({
      backend: r.backend,
      substeps: r.substeps,
      baseline: controls[i],
      successful: windows([...r.hits.keys()]),
      selected: selected === null ? null : r.hits.get(selected)!,
    })),
    selected,
    replay: selected === null ? null : recording(track, selected, hold),
  }
}
