// From studio: node benchmarks/denoise/specular.mjs OLD_BINARY [PNG_DIRECTORY] > report.json
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { binary } from '../native-cli.mjs'
import {
  createRenderer,
  edgeThreshold,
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

const [, , old, output] = process.argv
assert.ok(old && process.argv.length <= 4, 'Usage: node specular.mjs OLD_BINARY [PNG_DIRECTORY]')
const candidate = { sampler: 'progressive', denoise: 'guided' }
const samples = [4, 16]
const highlightFraction = 0.01

function glassAssembly() {
  const scene = example('assembly')
  scene.name = 'Glass spindle'
  scene.materials.opal = { kind: 'glass', color: '#c8efff', roughness: 0.015, ior: 1.52 }
  scene.materials.shell = { kind: 'metal', color: '#ecd2a1', roughness: 0.075 }
  scene.parts.shade.dimensions = [9, 9, 0.7]
  scene.parts.globe.dimensions = [10, 6, 8]
  scene.camera.eye = [24, -30, 7]
  return scene
}

function dispersionStudy() {
  const scene = example('allegra')
  scene.name = 'Ice blue study'
  scene.materials.stone.color = '#b3e2ff'
  scene.materials.stone.dispersion = 0.044
  scene.materials.metal.color = '#edba66'
  scene.camera.eye = [-15, -32, 9]
  scene.camera.span = 14
  return scene
}

function clearCarriage() {
  const scene = example('carriage')
  scene.name = 'Clear carriage'
  scene.materials.blue = { kind: 'glass', color: '#c7f8e5', roughness: 0.036, ior: 1.5 }
  scene.materials.alloy.roughness = 0.09
  scene.camera.eye = [-40, -110, 42]
  return scene
}

function polishedWedges() {
  const scene = example('mesh')
  scene.name = 'Smoked glass and polished copper'
  scene.materials.clay = { kind: 'metal', color: '#e5976d', roughness: 0.19 }
  scene.materials.slate = { kind: 'glass', color: '#acc2d2', roughness: 0.08, ior: 1.57 }
  return scene
}

function summary(trials) {
  return Object.fromEntries(
    samples.map((count) => [
      count,
      summarize(
        trials.filter((row) => row.samples === count),
        ['highlightRgbMse', 'highlightLumaBias'],
      ),
    ]),
  )
}

function benchmark(name, scene, root, binaries) {
  function renderer(mode) {
    const home = mkdtempSync(join(root, mode + '-'))
    return createRenderer(name, scene, home, output, binaries[mode])
  }
  const render = { old: renderer('old'), new: renderer('new') }
  const target = render.old('reference', reference)
  const edges = referenceEdges(target.image)
  const luma = luminance(target.image)
  const highlightThreshold = luma
    .slice()
    .sort()
    .at(-Math.ceil(luma.length * highlightFraction))
  const highlights = []
  for (let i = 0; i < luma.length; i++) if (luma[i] >= highlightThreshold) highlights.push(4 * i)
  assert.ok(highlights.length, `No reference highlights in ${name}`)

  const trials = []
  const order = ['old', 'new']
  for (const count of samples) {
    for (const sampleSeed of seeds) {
      const options = { ...candidate, samples: count, sampleSeed }
      for (const mode of order) {
        const { image, elapsedMs } = render[mode](`${mode}-${count}-${sampleSeed}`, options)
        const actual = luminance(image)
        trials.push({
          mode,
          samples: count,
          sampleSeed,
          elapsedMs,
          ...score(image, target.image, edges),
          highlightRgbMse: maskedRgbMse(image, target.image, highlights),
          highlightLumaBias:
            highlights.reduce((sum, offset) => sum + (actual[offset / 4] - luma[offset / 4]), 0) /
            highlights.length,
        })
      }
      order.reverse()
    }
  }
  return {
    name,
    heldOut: name === 'wedges',
    referenceElapsedMs: target.elapsedMs,
    edgePixels: edges.length,
    highlightThreshold,
    highlightPixels: highlights.length,
    summary: summary(trials),
    trials,
  }
}

if (output) mkdirSync(output, { recursive: true })
const root = mkdtempSync(join(tmpdir(), 'specular-'))
try {
  // Freeze both builds so a concurrent rebuild cannot change later trials.
  const binaries = {}
  const builds = {}
  for (const [mode, path] of Object.entries({ old: resolve(old), new: binary })) {
    binaries[mode] = join(root, mode + (process.platform === 'win32' ? '.exe' : ''))
    copyFileSync(path, binaries[mode])
    builds[mode] = {
      sha256: createHash('sha256').update(readFileSync(binaries[mode])).digest('hex'),
    }
  }
  const scenes = Object.entries({
    allegra: example('allegra'),
    assembly: example('assembly'),
    'glass-assembly': glassAssembly(),
    dispersion: dispersionStudy(),
    'clear-carriage': clearCarriage(),
    wedges: polishedWedges(),
  }).map(([name, scene]) => benchmark(name, scene, root, binaries))
  console.log(
    JSON.stringify(
      {
        builds,
        settings,
        reference: { ...reference, build: 'old' },
        candidate,
        samples,
        seeds,
        metrics: {
          error: 'RGB MSE in 8-bit display space, equally weighted per trial',
          edges:
            'Reference pixels differing from a four-connected neighbor by at least edgeThreshold in luma',
          edgeThreshold,
          highlights:
            'Brightest 1% by reference luma including ties. Bias is mean candidate minus reference luma.',
          highlightFraction,
          elapsedMs: 'Native render elapsedMs',
        },
        development: summary(scenes.filter((scene) => !scene.heldOut).flatMap((scene) => scene.trials)),
        heldOut: summary(scenes.find((scene) => scene.heldOut).trials),
        scenes,
      },
      null,
      2,
    ),
  )
  // Keep individual highlight measurements visible even when overall error falls.
  for (const { name, summary } of scenes) {
    for (const count of samples) {
      const pair = summary[count]
      for (const metric of ['meanRgbMse', 'meanEdgeRgbMse']) {
        assert.ok(
          pair.new[metric] < pair.old[metric],
          `${name} at ${count} samples regressed on ${metric}`,
        )
      }
      if (pair.new.meanHighlightRgbMse > pair.old.meanHighlightRgbMse) {
        console.warn(`${name} at ${count} samples has higher highlight error`)
      }
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
