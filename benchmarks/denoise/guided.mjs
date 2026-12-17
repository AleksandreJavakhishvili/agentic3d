// From studio, run node benchmarks/denoise/guided.mjs [output-directory] [samples] [--diffuse]
// JSON goes to stdout. The optional directory receives the original render PNGs.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  settings,
  reference,
  seeds,
  edgeThreshold,
  referenceEdges,
  score,
  summarize,
  example,
  createRenderer,
} from './guided-helpers.mjs'

const output = process.argv[2]
const samples = Number(process.argv[3] ?? 4)
assert.ok(Number.isInteger(samples) && samples > 0 && samples <= 512)
const candidate = { samples, sampler: 'progressive' }
const modes =
  process.argv[4] === '--diffuse'
    ? { diffuse: 'diffuse', existing: true, guided: 'guided' }
    : { raw: false, existing: true, guided: 'guided' }

function benchmark(name, home) {
  const render = createRenderer(name, example(name), home, output)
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

// The coverage pass targets noisy matte silhouettes. Protect the other scenes too.
if (samples === 8 && modes.diffuse) {
  for (const {
    name,
    summary: { guided, diffuse },
  } of scenes) {
    for (const metric of ['meanRgbMse', 'meanEdgeRgbMse']) {
      assert.ok(diffuse[metric] <= guided[metric], `${name} diffuse regressed on ${metric}`)
    }
  }
}
