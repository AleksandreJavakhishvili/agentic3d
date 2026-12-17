// From studio: node --import tsx benchmarks/denoise/specular.mjs [--preview|--split] OLD_BINARY [PNG_DIRECTORY] > report.json
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { edgeContrast } from './contrast.mjs'
import { binary } from '../native-cli.mjs'
import {
  createRenderer,
  dispersionStudy,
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

const split = process.argv[2] === '--split'
const preview = process.argv[2] === '--preview'
const args = process.argv.slice(preview || split ? 3 : 2)
const [old, output] = args
assert.ok(
  old && args.length <= 2,
  'Usage: node specular.mjs [--preview|--split] OLD_BINARY [PNG_DIRECTORY]',
)
const candidate = { sampler: 'progressive', denoise: 'guided' }
const samples = [4, 16]
const highlightFraction = 0.01

function previewScenes() {
  const desk = JSON.parse(readFileSync(new URL('../lamp/agentic3d/scene.json', import.meta.url)))
  desk.materials.Petrol_enamel.color = '#496588'
  return {
    desk,
    allegra: example('allegra'),
    'beacon-steps': example('beacon-steps'),
    carriage: example('carriage'),
    assembly: example('assembly'),
    wedges: polishedWedges(),
  }
}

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
        ['highlightRgbMse', 'highlightLumaBias', 'slope', 'reversed', 'mae'],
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

  function measure(mode, count, sampleSeed, image, elapsedMs) {
    const actual = luminance(image)
    return {
      mode,
      samples: count,
      sampleSeed,
      elapsedMs,
      ...score(image, target.image, edges),
      ...edgeContrast(image, target.image),
      highlightRgbMse: maskedRgbMse(image, target.image, highlights),
      highlightLumaBias:
        highlights.reduce((sum, offset) => sum + (actual[offset / 4] - luma[offset / 4]), 0) /
        highlights.length,
    }
  }
  const trials = []
  if (preview) {
    for (const sampleSeed of seeds) {
      const options = { samples: 4, sampler: 'random', denoise: false, sampleSeed }
      const { image, elapsedMs } = render.old('raw-4-' + sampleSeed, options)
      const check = render.new('raw-check-4-' + sampleSeed, options)
      assert.ok(image.data.equals(check.image.data), name + ' raw pixels changed')
      trials.push(measure('raw', 4, sampleSeed, image, elapsedMs))
    }
    const checkOptions = { ...candidate, samples: 32, sampleSeed: 1 }
    const oldImage = render.old('old-32-1', checkOptions).image
    const newImage = render.new('new-32-1', checkOptions).image
    assert.ok(oldImage.data.equals(newImage.data), name + ' 32-sample pixels changed')
  }
  const order = ['old', 'new']
  for (const count of samples) {
    for (const sampleSeed of seeds) {
      const options = { ...candidate, samples: count, sampleSeed }
      for (const mode of order) {
        const label = `${mode}-${count}-${sampleSeed}`
        const request = split && mode === 'new' ? { ...options, sampler: 'split' } : options
        const { image, elapsedMs } = render[mode](label, request)
        if (split && mode === 'old' && sampleSeed === 1) {
          const control = render.new('progressive-' + count, options)
          assert.ok(image.data.equals(control.image.data), name + ' progressive output changed')
        }
        trials.push(measure(mode, count, sampleSeed, image, elapsedMs))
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
  const scenes = Object.entries(
    preview
      ? previewScenes()
      : {
          allegra: example('allegra'),
          assembly: example('assembly'),
          'glass-assembly': glassAssembly(),
          dispersion: dispersionStudy(),
          'clear-carriage': clearCarriage(),
          wedges: polishedWedges(),
        },
  ).map(([name, scene]) => benchmark(name, scene, root, binaries))
  console.log(
    JSON.stringify(
      {
        builds,
        settings,
        reference: { ...reference, build: 'old' },
        candidate: split ? { old: candidate, new: { ...candidate, sampler: 'split' } } : candidate,
        ...(preview ? { raw: { samples: 4, sampler: 'random', denoise: false, build: 'old' } } : {}),
        samples,
        seeds,
        metrics: {
          error: 'RGB MSE in 8-bit display space, equally weighted per trial',
          edges:
            'Reference pixels differing from a four-connected neighbor by at least edgeThreshold in luma',
          edgeThreshold,
          slope:
            'Origin-constrained gradient slope across reference edges. One means matching contrast on average.',
          reversed:
            'Fraction of signed gradients opposite to the reference. Flat gradients count as zero reversals.',
          mae: 'Mean absolute error of signed luma differences across adjacent reference pixels at or above edgeThreshold.',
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
      if (split) {
        if (name === 'assembly') assert.equal(pair.new.meanRgbMse, pair.old.meanRgbMse)
        if (pair.new.meanRgbMse > pair.old.meanRgbMse)
          console.warn(name + ' at ' + count + ' samples has higher RGB error')
      } else if (preview) {
        assert.ok(pair.new.meanRgbMse <= pair.old.meanRgbMse, name + ' RGB error increased')
        if (pair.new.meanEdgeRgbMse > pair.old.meanEdgeRgbMse)
          console.warn(name + ' at ' + count + ' samples has higher edge error')
      } else {
        for (const metric of ['meanRgbMse', 'meanEdgeRgbMse']) {
          assert.ok(
            pair.new[metric] < pair.old[metric],
            `${name} at ${count} samples regressed on ${metric}`,
          )
        }
      }
      if (pair.new.meanHighlightRgbMse > pair.old.meanHighlightRgbMse) {
        console.warn(`${name} at ${count} samples has higher highlight error`)
      }
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
