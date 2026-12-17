// From studio, run node benchmarks/denoise/guided.mjs [output-directory] [samples]
// JSON goes to stdout. The optional directory receives the original render PNGs.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { pixelDifference } from '../../src/metrics.ts'
import { run } from '../native-cli.mjs'

const output = process.argv[2]
const settings = { width: 256, height: 192, backend: 'cpu', adaptive: false, toneMapping: 'standard' }
const reference = { samples: 384, sampler: 'random', sampleSeed: 65535, denoise: false }
const samples = Number(process.argv[3] ?? 4)
assert.ok(Number.isInteger(samples) && samples > 0 && samples <= 512)
const candidate = { samples, sampler: 'progressive' }
const seeds = [1, 2, 3]
const modes = { raw: false, existing: true, guided: 'guided' }
const edgeThreshold = 24

// Mark both sides of a horizontal or vertical contrast in the reference only.
function referenceEdges({ data, width, height }) {
  const luma = Float64Array.from(
    { length: width * height },
    (_, i) => 0.2126 * data[4 * i] + 0.7152 * data[4 * i + 1] + 0.0722 * data[4 * i + 2],
  )
  const mask = new Uint8Array(luma.length)
  function compare(i, j) {
    if (Math.abs(luma[i] - luma[j]) >= edgeThreshold) mask[i] = mask[j] = 1
  }
  for (let i = 0; i < mask.length; i++) {
    if (i % width) compare(i, i - 1)
    if (i >= width) compare(i, i - width)
  }
  const offsets = []
  for (let i = 0; i < mask.length; i++) if (mask[i]) offsets.push(4 * i)
  assert.ok(offsets.length, 'No reference edges found')
  return offsets
}

function score(image, target, edges) {
  let squared = 0
  for (const offset of edges) {
    for (let i = offset; i < offset + 3; i++) squared += (image.data[i] - target.data[i]) ** 2
  }
  return { rgbMse: pixelDifference(image, target).mse, edgeRgbMse: squared / (3 * edges.length) }
}

function summarize(trials) {
  return Object.fromEntries(
    Object.keys(modes).map((mode) => {
      const rows = trials.filter((trial) => trial.mode === mode)
      const mean = (key) => rows.reduce((sum, row) => sum + row[key], 0) / rows.length
      const times = rows.map((row) => row.elapsedMs).sort((a, b) => a - b)
      const mid = times.length / 2
      return [
        mode,
        {
          count: rows.length,
          meanRgbMse: mean('rgbMse'),
          meanEdgeRgbMse: mean('edgeRgbMse'),
          meanElapsedMs: mean('elapsedMs'),
          medianElapsedMs: (times[Math.ceil(mid) - 1] + times[Math.floor(mid)]) / 2,
        },
      ]
    }),
  )
}

function benchmark(name, home) {
  const scene = JSON.parse(readFileSync(new URL(`../../examples/${name}.json`, import.meta.url)))
  const { revision } = run(home, 'replace', { base: 1, scene, label: name, select: [] })
  function render(label, options) {
    const request = { revision, ...settings, ...options }
    const shot = run(home, 'render', request)
    for (const [key, value] of Object.entries(request))
      assert.equal(shot[key], value, `${name} ${label} returned unexpected ${key}`)
    assert.ok(Number.isFinite(shot.elapsedMs) && shot.elapsedMs >= 0)
    const png = readFileSync(shot.png)
    const image = PNG.sync.read(png)
    assert.equal(image.width, settings.width)
    assert.equal(image.height, settings.height)
    if (output) writeFileSync(join(output, `${name}-${label}.png`), png)
    return { image, elapsedMs: shot.elapsedMs }
  }

  const target = render('reference', reference)
  const edges = referenceEdges(target.image)
  const trials = []
  // Rotate order so each mode runs first, second and last once.
  const order = Object.keys(modes)
  for (const sampleSeed of seeds) {
    for (const mode of order) {
      const options = { ...candidate, sampleSeed, denoise: modes[mode] }
      const { image, elapsedMs } = render(`${mode}-${sampleSeed}`, options)
      trials.push({ sampleSeed, mode, elapsedMs, ...score(image, target.image, edges) })
    }
    order.push(order.shift())
  }
  return {
    name,
    heldOut: name === 'carriage',
    referenceElapsedMs: target.elapsedMs,
    edgePixels: edges.length,
    summary: summarize(trials),
    trials,
  }
}

if (output) mkdirSync(output, { recursive: true })
const scenes = ['beacon-steps', 'assembly', 'allegra', 'porter', 'carriage'].map((name) => {
  const home = mkdtempSync(join(tmpdir(), 'guided-'))
  try {
    return benchmark(name, home)
  } catch (error) {
    throw new Error(`Benchmark failed for ${name}: ${error.message}`, { cause: error })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

const report = {
  settings,
  reference,
  candidate,
  seeds,
  modes,
  metrics: {
    error: 'Mean squared RGB error in 8-bit display space, equally weighted per trial',
    edges: 'Pixels differing from any four-connected reference neighbor by at least the luma threshold',
    edgeThreshold,
    elapsedMs: 'Native render elapsedMs',
  },
  development: summarize(scenes.filter((scene) => !scene.heldOut).flatMap((scene) => scene.trials)),
  heldOut: summarize(scenes.filter((scene) => scene.heldOut).flatMap((scene) => scene.trials)),
  scenes,
}
console.log(JSON.stringify(report, null, 2))

// Guard both smooth areas and silhouettes on the four-sample workload.
if (samples === 4) {
  for (const {
    name,
    summary: { guided, existing },
  } of scenes) {
    for (const metric of ['meanRgbMse', 'meanEdgeRgbMse']) {
      assert.ok(guided[metric] < existing[metric], `${name} regressed on ${metric}`)
    }
  }
}
