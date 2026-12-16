import { playbackIntervals } from './playback-audit.js'
import { z } from 'zod'
import { glbSupportShape, prepareGlbSupport } from './support-audit.js'
import { sha256 } from './digest.js'

const endpoint = z.int().min(1).max(1000)
export const supportRates = z
  .strictObject(glbSupportShape)
  .omit({ summaryOnly: true, hz: true })
  .extend({
    rates: z
      .union([
        z
          .array(glbSupportShape.hz.unwrap())
          .min(1)
          .max(12)
          .refine((a) => new Set(a).size === a.length, 'Choose distinct observation rates'),
        z
          .strictObject({ fromHz: endpoint, toHz: endpoint })
          .refine((r) => r.fromHz <= r.toHz, 'Expected fromHz <= toHz'),
      ])
      .describe(
        'Explicit rates or an inclusive integer Hz range. Every rounded grid must yield 3–600 samples and pass.',
      ),
  })
export const rateAuditOptions = supportRates.extend({ summaryOnly: z.boolean().default(true) })
type Checks = z.output<typeof supportRates>
type Observation = {
  hz: number
  sampleCount: number
  passed: boolean
  failures: number
  firstFailure: number | null
  minimumMarginMm: number | null
}
type Grid = Observation & { requestedHz: number; reasons: string[] }

export function requestedRates(rates: Checks['rates']) {
  return Array.isArray(rates)
    ? rates
    : Array.from({ length: rates.toHz - rates.fromHz + 1 }, (_, i) => rates.fromHz + i)
}

export async function auditGlbSupportRates(
  bytes: Uint8Array,
  input: z.input<typeof rateAuditOptions>,
  module?: WebAssembly.Module,
) {
  const { rates, summaryOnly, ...checks } = rateAuditOptions.parse(input)
  const playback = await prepareGlbSupport(
    bytes,
    { ...checks, review: false, summaryOnly: true },
    module,
  )
  const requested = requestedRates(rates)
  const counts = requested.map((hz) => playbackIntervals(playback.duration, hz))
  const grids = new Map<number, Grid>()
  const rows: Grid[] = []
  for (const [index, requestedHz] of requested.entries()) {
    const intervals = counts[index]
    let grid = grids.get(intervals)
    if (!grid) {
      const r = await playback.check(requestedHz)
      grid = {
        requestedHz,
        hz: r.hz,
        sampleCount: r.sampleCount,
        passed: r.passed,
        failures: r.failures,
        firstFailure: r.firstFailure,
        reasons: r.timeline.find((t) => t.sample === r.firstFailure)?.failures ?? [],
        minimumMarginMm: r.timeline.find((t) => t.sample === r.lowestMarginSample)?.marginMm ?? null,
      }
      grids.set(intervals, grid)
    }
    if (!summaryOnly) rows.push({ ...grid, requestedHz })
  }
  const unique = [...grids.values()]
  const failed = unique.filter((r) => !r.passed)
  const summary = {
    requestedRates: requested.length,
    uniqueGrids: unique.length,
    checkedSamples: unique.reduce((n, r) => n + r.sampleCount, 0),
    failedGrids: failed.length,
    firstFailure:
      failed.sort((a, b) => (a.firstFailure ?? Infinity) - (b.firstFailure ?? Infinity))[0] ?? null,
    worstMargin:
      unique
        .filter((r) => r.minimumMarginMm !== null)
        .sort((a, b) => a.minimumMarginMm! - b.minimumMarginMm!)[0] ?? null,
  }
  return {
    passed: !failed.length,
    duration: playback.duration,
    sha256: sha256(bytes),
    summary,
    observations: rows,
  }
}

// Keep the existing explicit-rate evidence. For ranges retain only the two
// witnesses in candidate reports so response size stays bounded.
export async function observeSupportRates(
  bytes: Uint8Array,
  support: Checks | undefined,
  module?: WebAssembly.Module,
) {
  if (!support) return { passed: true, observations: [] as Observation[] }
  const range = !Array.isArray(support.rates)
  const { passed, summary, observations } = await auditGlbSupportRates(
    bytes,
    { ...support, summaryOnly: range },
    module,
  )
  if (range) {
    const witnesses = new Set([summary.firstFailure, summary.worstMargin])
    return { passed, sweep: summary, observations: [...witnesses].filter((r): r is Grid => !!r) }
  }
  return { passed, observations: observations.map(({ requestedHz, reasons, ...r }) => r) }
}
