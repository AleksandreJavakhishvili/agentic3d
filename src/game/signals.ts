import { z } from 'zod'
import type { GameEvent, RuleDecision } from './rules.js'

export const maxSignalShift = z
  .int()
  .nonnegative()
  .optional()
  .describe(
    'Compare all ordered events and rule decisions across tick boundaries. Maximum absolute tick shift per signal.',
  )
export type Signal = GameEvent | { rule: number; decision: RuleDecision }
export function equalSignal(a: Signal | null, b: Signal | null) {
  if (!a || !b) return a === b
  if ('rule' in a) return 'rule' in b && a.rule === b.rule && a.decision === b.decision
  return !('rule' in b) && a.type === b.type && a.entity === b.entity && a.other === b.other
}

type TimedSignal = Signal & { tick: number }
export class SignalLog {
  private entries: TimedSignal[] = []

  record(tick: number, signal: Signal) {
    if (this.entries.length >= 100000)
      throw Error('Replay exceeds 100000 signals. Shorten the recording.')
    this.entries.push({ ...signal, tick })
  }

  compare(other: SignalLog, tolerance: number) {
    const originalCount = this.entries.length
    const againstCount = other.entries.length
    let peakShift = 0
    let peak: { index: number; original: TimedSignal; against: TimedSignal } | null = null
    let firstMismatch: {
      index: number
      reason: 'sequence' | 'timing'
      original: TimedSignal | null
      against: TimedSignal | null
    } | null = null
    for (let index = 0; index < Math.max(originalCount, againstCount); index++) {
      const original = this.entries[index] ?? null
      const against = other.entries[index] ?? null
      // After an insertion or deletion ordinal pairs no longer measure timing drift.
      if (!original || !against || !equalSignal(original, against)) {
        firstMismatch ??= { index, reason: 'sequence', original, against }
        return {
          originalCount,
          againstCount,
          peakShift: null,
          peak: null,
          matched: false,
          firstMismatch,
        }
      }
      const shift = Math.abs(original.tick - against.tick)
      if (shift > peakShift) {
        peakShift = shift
        peak = { index, original, against }
      }
      if (shift > tolerance) firstMismatch ??= { index, reason: 'timing', original, against }
    }
    return { originalCount, againstCount, peakShift, peak, matched: !firstMismatch, firstMismatch }
  }
}
