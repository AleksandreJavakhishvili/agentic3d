// node --import tsx benchmarks/denoise/robust.mjs [png-directory]
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createRenderer,
  example,
  luminance,
  maskedRgbMse,
  reference,
  referenceEdges,
  score,
  seeds,
  settings,
  summarize,
} from './guided-helpers.mjs'

const output = process.argv[2]
if (output) mkdirSync(output, { recursive: true })
const toneMapping = 'filmic'
const control = { ...reference, toneMapping }
const candidate = { samples: 24, sampler: 'progressive', toneMapping }
const metrics = ['brightErrors', 'darkErrors', 'highlightRgbMse']
function benchmark(name, home) {
  const scene = example(name)
  if (name === 'allegra') scene.exposure = -0.375
  const render = createRenderer(name, scene, home, output)
  const target = render('reference', control).image
  const edges = referenceEdges(target)
  const expected = luminance(target)
  const threshold = expected.slice().sort()[Math.floor(expected.length * 0.99)]
  const highlights = []
  for (let i = 0; i < expected.length; i++) if (expected[i] >= threshold) highlights.push(4 * i)
  const trials = []
  const order = ['guided', 'robust']
  for (const sampleSeed of seeds) {
    for (const mode of order) {
      const { image, elapsedMs } = render(mode + '-' + sampleSeed, {
        ...candidate,
        denoise: mode,
        sampleSeed,
      })
      const actual = luminance(image)
      let brightErrors = 0,
        darkErrors = 0
      for (let i = 0; i < expected.length; i++) {
        const error = actual[i] - expected[i]
        if (error >= 48) brightErrors++
        if (error <= -48) darkErrors++
      }
      trials.push({
        mode,
        sampleSeed,
        elapsedMs,
        ...score(image, target, edges),
        brightErrors,
        darkErrors,
        highlightRgbMse: maskedRgbMse(image, target, highlights),
      })
    }
    order.reverse()
  }
  const summary = summarize(trials, metrics)
  console.error(name, JSON.stringify(summary))
  return { name, summary, trials }
}
const root = mkdtempSync(join(tmpdir(), 'robust-'))
try {
  const scenes = ['allegra', 'assembly', 'stereo', 'carriage', 'openwork'].map((name) =>
    benchmark(name, join(root, name)),
  )
  console.log(
    JSON.stringify(
      { settings: { ...settings, toneMapping }, control, candidate, seeds, scenes },
      null,
      2,
    ),
  )
  const { guided, robust } = scenes[0].summary
  assert.ok(robust.meanBrightErrors < guided.meanBrightErrors)
  assert.ok(robust.meanRgbMse < guided.meanRgbMse)
} finally {
  rmSync(root, { recursive: true, force: true })
}
