import type { auditGlbMotion } from './playback-audit.js'
import type { compareGlbMotion } from './compare-motion.js'

type Audit = Awaited<ReturnType<typeof auditGlbMotion>>
type Comparison = Awaited<ReturnType<typeof compareGlbMotion>>

// Group by physical check, never by mesh count. Failure witnesses are separate
// from maxima because tolerances can differ between windows.
export function motionSummary(report: Audit | Comparison) {
  const groups = new Map<
    string,
    {
      rules: number
      maxErrorMm: number
      minBendMm?: number
      minProjectedMm?: number
      failedRules?: number
      firstFailure?: { object: string; time: number }
    }
  >()
  for (const row of report.results) {
    const key = 'kind' in row ? row.kind : row.mode
    if (!groups.has(key)) groups.set(key, { rules: 0, maxErrorMm: 0 })
    const group = groups.get(key)!
    group.rules++
    group.maxErrorMm = Math.max(group.maxErrorMm, row.maxErrorMm)
    if ('minBendMm' in row && row.minBendMm !== undefined)
      group.minBendMm = Math.min(group.minBendMm ?? Infinity, row.minBendMm)
    if ('minProjectedMm' in row && row.minProjectedMm !== undefined)
      group.minProjectedMm = Math.min(group.minProjectedMm ?? Infinity, row.minProjectedMm)
    if (row.failures) {
      group.failedRules = (group.failedRules ?? 0) + 1
      if (!group.firstFailure || row.firstFailure! < group.firstFailure.time)
        group.firstFailure = { object: row.object, time: row.firstFailure! }
    }
  }
  return { passed: report.passed, sampleCount: report.sampleCount, checks: Object.fromEntries(groups) }
}
