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
  const { summaryOnly, ...support } = rateAuditOptions.parse(input)
  const audit = await prepareRates(bytes, support, module)
  return audit.finish(summaryOnly)
}

async function prepareRates(
  bytes: Uint8Array,
  { rates, ...checks }: Checks,
  module?: WebAssembly.Module,
) {
  const playback = await prepareGlbSupport(
    bytes,
    { ...checks, review: false, summaryOnly: true },
    module,
  )
  const requested = requestedRates(rates)
  // Validate every rate before screening. Different durations can collapse
  // different sets of requested rates onto one playback grid.
  const counts = requested.map((hz) => playbackIntervals(playback.duration, hz))
  const canonical = new Map<number, number>()
  for (const [i, count] of counts.entries()) {
    if (!canonical.has(count)) canonical.set(count, requested[i])
  }
  const grids = new Map<number, Grid>()
  async function check(intervals: number) {
    let grid = grids.get(intervals)
    if (!grid) {
      const requestedHz = canonical.get(intervals)!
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
    return grid
  }
  async function finish(summaryOnly: boolean) {
    // Preserve requested order for tied witnesses, even after a probe.
    const unique: Grid[] = []
    for (const intervals of canonical.keys()) unique.push(await check(intervals))
    const rows = summaryOnly
      ? []
      : requested.map((requestedHz, i) => ({
          ...grids.get(counts[i])!,
          requestedHz,
        }))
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

  return { finish, probe: (hz: number) => check(counts[requested.indexOf(hz)]) }
}

// Reuse only the requested rate within one search. Each new delivery must
// supply its own evidence and every accepted candidate needs the full audit.
export function supportSearch(
  support: Checks | undefined,
  retryFailedRateFirst: boolean,
  module?: WebAssembly.Module,
) {
  if (retryFailedRateFirst && (!support || Array.isArray(support.rates)))
    throw Error('retryFailedRateFirst requires a support rate range')
  let previousHz: number | undefined
  return async (bytes: Uint8Array) => {
    if (!support) return { passed: true, observations: [] as Observation[] }
    const range = !Array.isArray(support.rates)
    const audit = await prepareRates(bytes, support, module)
    if (previousHz !== undefined) {
      const rejectedAt = await audit.probe(previousHz)
      if (!rejectedAt.passed) return { passed: false, rejectedAt, observations: [rejectedAt] }
    }
    const { passed, summary, observations } = await audit.finish(range)
    if (range) {
      const { firstFailure, worstMargin } = summary
      if (retryFailedRateFirst && firstFailure)
        previousHz = (worstMargin?.passed === false ? worstMargin : firstFailure).requestedHz
      const witnesses = new Set([firstFailure, worstMargin])
      return { passed, sweep: summary, observations: [...witnesses].filter((r): r is Grid => !!r) }
    }
    return { passed, observations: observations.map(({ requestedHz, reasons, ...r }) => r) }
  }
}
