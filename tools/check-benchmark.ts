import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const row = z.object({
  fixture: z.string(),
  fixtureSha256: digest,
  referenceSha256: digest,
  backend: z.string(),
  device: z.string(),
  threads: z.int().positive().optional(),
  sampler: z.string(),
  medians: z.object({ endToEndMs: z.number().positive() }),
  mse: z.number().nonnegative(),
})
const report = z.object({
  host: z.record(z.string(), z.string()),
  config: z.record(z.string(), z.unknown()),
  results: z.array(row).min(1),
})
const limits = { mse: 0.02, endToEndMs: 0.15 }
export function checkBenchmark(baseline: unknown, candidate: unknown) {
  const before = report.parse(baseline),
    after = report.parse(candidate)
  if (!isDeepStrictEqual(before.host, after.host) || !isDeepStrictEqual(before.config, after.config))
    throw Error('Benchmark host or settings changed')
  const key = (r: z.infer<typeof row>) => JSON.stringify([r.fixture, r.backend, r.sampler])
  const pending = new Map(before.results.map((r) => [key(r), r]))
  if (pending.size !== before.results.length || pending.size !== after.results.length)
    throw Error('Benchmark coverage changed')
  const comparisons = after.results.map((current) => {
    const id = key(current)
    const old = pending.get(id)
    if (!old) throw Error('Unexpected or repeated benchmark ' + id)
    pending.delete(id)
    const { medians, mse, ...context } = current
    const { medians: previous, mse: oldMse, ...oldContext } = old
    if (!isDeepStrictEqual(context, oldContext))
      throw Error('Scene, device or reference changed for ' + id)
    const regressions = []
    if (mse > oldMse * (1 + limits.mse)) regressions.push('mse')
    if (medians.endToEndMs > previous.endToEndMs * (1 + limits.endToEndMs))
      regressions.push('endToEndMs')
    return {
      fixture: current.fixture,
      backend: current.backend,
      sampler: current.sampler,
      mse: { before: oldMse, after: mse },
      endToEndMs: { before: previous.endToEndMs, after: medians.endToEndMs },
      regressions,
    }
  })
  return { passed: comparisons.every((c) => !c.regressions.length), limits, comparisons }
}
