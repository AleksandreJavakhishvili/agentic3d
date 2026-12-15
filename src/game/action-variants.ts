import { z } from 'zod'
import { maxTicks, totalTicks } from '../recording.js'
import { createRecorder, inputSchema, inputTicks, type Input } from './inputs.js'
const tick = z.int().min(1).max(maxTicks)
export const actionRange = z.strictObject({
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
})

export function windows(ticks: number[]) {
  const ranges: { from: number; through: number }[] = []
  for (const tick of ticks) {
    const last = ranges.at(-1)
    if (last && last.through + 1 === tick) last.through = tick
    else ranges.push({ from: tick, through: tick })
  }
  return ranges
}

export function middleOfWidest(ranges: ReturnType<typeof windows>) {
  const widest = ranges.reduce<(typeof ranges)[number] | undefined>(
    (best, r) => (!best || r.through - r.from > best.through - best.from ? r : best),
    undefined,
  )
  return widest ? Math.floor((widest.from + widest.through) / 2) : null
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

export function actionVariants(
  inputs: z.output<typeof inputSchema>,
  range: z.output<typeof actionRange>,
) {
  const { from, through, press, hold } = range
  const length = totalTicks(inputs)
  if (through < from || through + hold - 1 > length) throw Error('Action range must fit the recording')
  if (through - from >= 256) throw Error('Action range exceeds 256 candidates')
  const track = actionTrack(inputs, press)
  const conflicts: number[] = [],
    starts: number[] = []
  for (let start = from; start <= through; start++) {
    // Require one released tick between separate presses.
    if (track.slice(Math.max(0, start - 2), start + hold).some((v) => v.action)) conflicts.push(start)
    else starts.push(start)
  }
  return {
    starts,
    conflicts: windows(conflicts),
    control: () => recording(track, 0, 0),
    at: (start: number) => recording(track, start, hold),
  }
}
