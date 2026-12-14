import { readFileSync } from 'node:fs'
import { checkBenchmark } from './check-benchmark.js'
import { pixelDifference, psnrDb } from '../src/metrics.js'
import { createHash } from 'node:crypto'
import { cpus, release } from 'node:os'
import { parseArgs } from 'node:util'
import { PNG } from 'pngjs'
import { z } from 'zod'
import allegra from '../examples/allegra.json' with { type: 'json' }
import lamp from '../examples/assembly.json' with { type: 'json' }
import { evaluate } from '../src/scene.js'
import { traceImage } from '../src/tracer.js'

const fixtures = { allegra, lamp }
const defaults = { width: 96, height: 72, samples: 4, reference: 64, warmup: 1, repeats: 3 }
type Backend = 'metal' | 'cpu'
const diagnostics = z.object({
  device: z.string(),
  threads: z.number().optional(),
  renderMs: z.number().nonnegative(),
  buildMs: z.number().nonnegative(),
})

function settings() {
  const { values } = parseArgs({
    options: {
      backend: { type: 'string' },
      sampler: { type: 'string' },
      fixture: { type: 'string' },
      baseline: { type: 'string' },
      denoise: { type: 'boolean' },
      scene: { type: 'string' },
      help: { type: 'boolean' },
      width: { type: 'string' },
      height: { type: 'string' },
      samples: { type: 'string' },
      reference: { type: 'string' },
      warmup: { type: 'string' },
      repeats: { type: 'string' },
    },
  })
  if (values.help) {
    console.log(
      'npm run -s bench -- [--baseline report.json] [--denoise] [--scene file.json] [--backend cpu|metal|both] [--fixture allegra|lamp|both] [--sampler random|progressive|both] ' +
        Object.entries(defaults)
          .map(([k, v]) => '[--' + k + ' ' + v + ']')
          .join(' '),
    )
    process.exit(0)
  }
  const config = { ...defaults }
  for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
    const n = Number(values[key] ?? defaults[key])
    if (!Number.isSafeInteger(n) || n < 1) throw Error('--' + key + ' requires a positive integer')
    config[key] = n
  }
  if (config.reference <= config.samples) throw Error('--reference must exceed --samples')
  if (config.width * config.height > 4096 * 4096 || config.reference > 1024)
    throw Error('Maximum 16,777,216 pixels and 1,024 reference samples')
  const backend =
    values.backend ?? (process.platform === 'darwin' && process.arch === 'arm64' ? 'both' : 'cpu')
  const fixture = values.fixture ?? 'both'
  if (backend !== 'both' && backend !== 'cpu' && backend !== 'metal')
    throw Error('Expected --backend cpu|metal|both')
  if (fixture !== 'both' && fixture !== 'allegra' && fixture !== 'lamp')
    throw Error('Expected --fixture allegra|lamp|both')
  const backends: Backend[] = backend === 'both' ? ['metal', 'cpu'] : [backend]
  const sampler = values.sampler ?? 'random'
  if (sampler !== 'random' && sampler !== 'progressive' && sampler !== 'both')
    throw Error('Expected random, progressive or both')
  if (config.repeats > 65535) throw Error('Maximum 65535 distinct seeds')
  const samplers: ('random' | 'progressive')[] =
    sampler === 'both' ? ['random', 'progressive'] : [sampler]
  if (values.scene && values.fixture) throw Error('Choose --scene or --fixture')
  return {
    baseline: values.baseline,
    scene: values.scene,
    config: {
      ...config,
      fixture: values.scene ? 'custom' : fixture,
      backends,
      samplers,
      referenceSeed: 65535,
      denoise: values.denoise ?? false,
    },
  }
}

function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b)
  const i = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2
}

function compare(image: Buffer, reference: Buffer) {
  const a = PNG.sync.read(image),
    b = PNG.sync.read(reference)
  const { mse, psnrDb } = pixelDifference(a, b)
  return { mse, psnrDb }
}

async function benchmark(
  input: unknown,
  backend: Backend,
  config: ReturnType<typeof settings>['config'],
) {
  const { width, height, samples, reference, warmup, repeats } = config
  const options = { width, height, samples, backend }
  const high = await traceImage(evaluate(input), {
    ...options,
    samples: reference,
    sampleSeed: config.referenceSeed,
    sampler: 'random',
  })
  if (high.backend !== backend) throw Error('Unexpected reference backend ' + high.backend)
  type Run = {
    sampleSeed: number
    mse: number
    psnrDb: ReturnType<typeof compare>['psnrDb']
    geometryMs: number
    buildMs: number
    traceMs: number
    traceImageMs: number
    endToEndMs: number
  }
  const trials = { random: [] as Run[], progressive: [] as Run[] }
  let device = '',
    threads: number | undefined
  for (let i = -warmup; i < repeats; i++) {
    for (const sampler of i % 2 ? config.samplers.toReversed() : config.samplers) {
      const sampleSeed = Math.max(0, i)
      const start = performance.now()
      const frame = evaluate(input)
      const evaluated = performance.now()
      const result = await traceImage(frame, {
        ...options,
        sampler,
        sampleSeed,
        denoise: config.denoise,
      })
      const end = performance.now()
      if (result.backend !== backend) throw Error('Unexpected backend ' + result.backend)
      const info = diagnostics.parse(JSON.parse(result.diagnostics))
      if (i < 0) continue
      device = info.device
      threads = info.threads
      trials[sampler].push({
        sampleSeed,
        ...compare(result.png, high.png),
        geometryMs: evaluated - start,
        buildMs: info.buildMs,
        traceMs: info.renderMs,
        traceImageMs: end - evaluated,
        endToEndMs: end - start,
      })
    }
  }
  return config.samplers.map((sampler) => {
    const runs = trials[sampler]
    const keys = ['geometryMs', 'buildMs', 'traceMs', 'traceImageMs', 'endToEndMs'] as const
    const medians = Object.fromEntries(keys.map((key) => [key, median(runs.map((run) => run[key]))]))
    const mse = runs.reduce((sum, r) => sum + r.mse, 0) / runs.length
    return {
      referenceSha256: createHash('sha256').update(high.png).digest('hex'),
      backend,
      device,
      threads,
      sampler,
      medians,
      mse,
      psnrDb: psnrDb(mse),
      runs,
    }
  })
}

async function main() {
  const { config, baseline, scene } = settings()
  const previous: unknown = baseline ? JSON.parse(readFileSync(baseline, 'utf8')) : undefined
  const inputs = scene ? { custom: JSON.parse(readFileSync(scene, 'utf8')) } : fixtures
  const results = []
  for (const [fixture, input] of Object.entries(inputs)) {
    if (config.fixture !== 'both' && fixture !== config.fixture) continue
    const fixtureSha256 = createHash('sha256').update(JSON.stringify(input)).digest('hex')
    for (const backend of config.backends) {
      console.error('Benchmarking', fixture, backend)
      for (const result of await benchmark(input, backend, config))
        results.push({ fixture, fixtureSha256, ...result })
    }
  }
  const report = {
    host: {
      platform: process.platform,
      arch: process.arch,
      os: release(),
      cpu: cpus()[0]?.model,
      node: process.version,
    },
    config,
    results,
  }
  const check = previous === undefined ? undefined : checkBenchmark(previous, report)
  console.log(JSON.stringify({ ...report, check }, null, 2))
  if (check && !check.passed) process.exitCode = 2
}
main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
