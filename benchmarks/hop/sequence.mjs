// RGB residual and its frame-to-frame change relative to an independent reference.
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  copyFileSync,
  mkdtempSync,
  rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { PNG } from 'pngjs'
import { run, binary } from '../native-cli.mjs'
import { createHash } from 'node:crypto'

const scene = readFileSync(new URL('./scene.json', import.meta.url))
const base = resolve(process.argv[2] ?? '.local/hop-frames')
const executable = process.env.AGENTIC3D_CANDIDATE || binary
const width = 320,
  height = 240,
  fps = 30
const sampleSeed = Number(process.env.SEED ?? 0)
const config = { width, height, fps, referenceSamples: 512, referenceSeed: 7431 }
const key = createHash('sha256').update(scene).update(JSON.stringify(config)).digest('hex')
const cache = join(base, key)
const supported = ['raw', 'guided', 'robust', 'diffuse']
const modes = process.argv.slice(3)
if (modes.some((m) => !supported.includes(m))) throw Error('Unknown filter')
if (!Number.isSafeInteger(sampleSeed) || sampleSeed < 0 || sampleSeed === config.referenceSeed)
  throw Error('Expected a different nonnegative candidate seed')
const home = mkdtempSync(join(tmpdir(), 'hop-frames-'))
const read = (file) => PNG.sync.read(readFileSync(file)).data
function render(path, time, options) {
  const start = performance.now()
  const shot = run(home, 'render', { time, width, height, ...options }, executable)
  const elapsed = performance.now() - start
  copyFileSync(shot.png, path)
  return elapsed
}
function score() {
  return { sse: 0, count: 0 }
}
function add(metric, square) {
  metric.sse += square
  metric.count += 3
}
function measure(data, reference, prior, metrics) {
  const residual = new Int16Array(width * height * 3)
  for (let i = 0; i < width * height; i++) {
    const p = i * 4,
      x = i % width
    let square = 0,
      change = 0,
      edge = false
    for (let c = 0; c < 3; c++) {
      const j = 3 * i + c
      const diff = (residual[j] = data[p + c] - reference[p + c])
      square += diff * diff
      if (prior) change += (diff - prior[j]) ** 2
      if (
        (x && Math.abs(reference[p + c] - reference[p + c - 4]) > 32) ||
        (i >= width && Math.abs(reference[p + c] - reference[p + c - width * 4]) > 32)
      )
        edge = true
    }
    add(metrics.all, square)
    if (prior) add(metrics.temporal, change)
    if (edge) add(metrics.edge, square)
    const r = reference[p],
      g = reference[p + 1],
      b = reference[p + 2]
    if (g > 85 && g - r > 45 && g - b > 12) add(metrics.mint, square)
  }
  return residual
}
try {
  run(home, 'replace', { base: 1, scene: JSON.parse(scene), label: 'Playback' }, executable)
  mkdirSync(cache, { recursive: true })
  const rows = {}
  for (const mode of modes.length ? modes : supported) {
    const dir = join(base, String(sampleSeed), mode)
    mkdirSync(dir, { recursive: true })
    const metrics = { all: score(), edge: score(), mint: score(), temporal: score() }
    let prior
    const times = []
    for (let frame = 0; frame <= fps; frame++) {
      const name = frame + '.png',
        time = frame / fps,
        path = join(dir, name),
        ref = join(cache, name)
      if (!existsSync(ref))
        render(ref, time, {
          samples: config.referenceSamples,
          sampleSeed: config.referenceSeed,
          sampler: 'split',
        })
      times.push(
        render(path, time, {
          samples: 8,
          sampler: 'split',
          sampleSeed,
          denoise: mode === 'raw' ? false : mode,
        }),
      )
      prior = measure(read(path), read(ref), prior, metrics)
    }
    const row = { medianMs: times.sort((a, b) => a - b)[Math.floor(times.length / 2)] }
    for (const [region, { sse, count }] of Object.entries(metrics)) {
      if (!count) throw Error('Empty mask ' + region)
      row[region] = { pixels: count / 3, rmse: Math.sqrt(sse / count) }
    }
    rows[mode] = row
    console.error(mode, row)
  }
  writeFileSync(
    join(base, 'results-' + sampleSeed + '.json'),
    JSON.stringify({ config, key, sampleSeed, rows }, null, 2) + '\n',
  )
} finally {
  rmSync(home, { recursive: true, force: true })
}
