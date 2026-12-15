import { z } from 'zod'
import type { Frame } from '../types.js'
import type { Recording } from './inputs.js'
import { actionRange, actionVariants, windows } from './action-variants.js'
import { SignalLog } from './signals.js'
import { createSession, runInputs } from './session.js'

export const maxTickShift = z
  .int()
  .nonnegative()
  .optional()
  .describe('Maximum absolute shift in the last replay tick relative to the current solver')
export const comparedRange = actionRange.extend({
  includeReplay: z
    .boolean()
    .optional()
    .describe('Include the first mismatching input recording for trace_game or package_game.'),
})
type Limits = { maxTickShift?: number; maxSignalShift?: number }

export function prepareRange(inputs: Recording['inputs'], range: z.output<typeof comparedRange>) {
  const variants = actionVariants(inputs, range)
  if (!variants.starts.length) throw Error('All action ticks conflict with other presses')
  return { ...variants, includeReplay: range.includeReplay }
}

async function observe(frame: Frame, inputs: Recording['inputs'], signals: boolean) {
  const log = signals ? new SignalLog() : undefined
  const session = await createSession(
    frame,
    log
      ? {
          event(event) {
            log.record(event.tick, event)
          },
          rule(tick, rule, decision) {
            log.record(tick, { rule, decision })
          },
        }
      : undefined,
  )
  try {
    runInputs(session, inputs)
    return { outcome: session.outcome(), log }
  } finally {
    session.free()
  }
}

export async function compareActions(
  original: Frame,
  against: Frame,
  range: ReturnType<typeof prepareRange>,
  limits: Limits,
) {
  const lost: number[] = [],
    gained: number[] = [],
    different: number[] = [],
    unreached: number[] = []
  const { maxTickShift, maxSignalShift } = limits
  async function check(start: number) {
    const { inputs } = range.at(start)
    const left = await observe(original, inputs, maxSignalShift !== undefined)
    const right = await observe(against, inputs, maxSignalShift !== undefined)
    const a = left.outcome,
      b = right.outcome
    if (a.ticks < start && b.ticks < start) unreached.push(start)
    if (a.status === 'won' && b.status !== 'won') lost.push(start)
    if (a.status !== 'won' && b.status === 'won') gained.push(start)
    const failures: string[] = []
    if (a.ticks < start !== b.ticks < start) failures.push('delivery')
    if (a.status !== b.status || a.score !== b.score) failures.push('outcome')
    if (maxTickShift !== undefined && Math.abs(a.ticks - b.ticks) > maxTickShift) failures.push('timing')
    const signalComparison =
      maxSignalShift !== undefined ? left.log!.compare(right.log!, maxSignalShift) : undefined
    if (signalComparison && !signalComparison.matched) failures.push('signals')
    if (!failures.length) return null
    return { start, original: a, against: b, failures, ...(signalComparison && { signalComparison }) }
  }
  let firstMismatch: Awaited<ReturnType<typeof check>> = null
  for (const start of range.starts) {
    const mismatch = await check(start)
    if (mismatch) {
      different.push(start)
      firstMismatch ??= mismatch
    }
  }
  return {
    tested: range.starts.length,
    conflicts: range.conflicts,
    unreached: windows(unreached),
    matched: !firstMismatch && unreached.length < range.starts.length,
    firstMismatch,
    ...(firstMismatch && range.includeReplay && { replay: range.at(firstMismatch.start) }),
    different: windows(different),
    lostWins: windows(lost),
    gainedWins: windows(gained),
  }
}
