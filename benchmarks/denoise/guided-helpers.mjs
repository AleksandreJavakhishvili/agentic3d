import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { pixelDifference } from '../../src/metrics.ts'
import { run } from '../native-cli.mjs'

export const settings = {
  width: 256,
  height: 192,
  backend: 'cpu',
  adaptive: false,
  toneMapping: 'standard',
}
export const reference = { samples: 384, sampler: 'random', sampleSeed: 65535, denoise: false }
export const seeds = [1, 2, 3]
export const edgeThreshold = 24

export function luminance({ data, width, height }) {
  return Float64Array.from(
    { length: width * height },
    (_, i) => 0.2126 * data[4 * i] + 0.7152 * data[4 * i + 1] + 0.0722 * data[4 * i + 2],
  )
}

// Mark both sides of a horizontal or vertical contrast in the reference only.
export function referenceEdges({ data, width, height }) {
  const luma = luminance({ data, width, height })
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

export function maskedRgbMse(image, target, offsets) {
  let squared = 0
  for (const offset of offsets) {
    for (let i = offset; i < offset + 3; i++) squared += (image.data[i] - target.data[i]) ** 2
  }
  return squared / (3 * offsets.length)
}

export function score(image, target, edges) {
  return { rgbMse: pixelDifference(image, target).mse, edgeRgbMse: maskedRgbMse(image, target, edges) }
}

export function summarize(trials, extraMetrics = []) {
  return Object.fromEntries(
    [...new Set(trials.map((row) => row.mode))].map((mode) => {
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
          ...Object.fromEntries(
            extraMetrics.map((key) => ['mean' + key[0].toUpperCase() + key.slice(1), mean(key)]),
          ),
          meanElapsedMs: mean('elapsedMs'),
          medianElapsedMs: (times[Math.ceil(mid) - 1] + times[Math.floor(mid)]) / 2,
        },
      ]
    }),
  )
}

export function example(name) {
  return JSON.parse(readFileSync(new URL(`../../examples/${name}.json`, import.meta.url)))
}

export function createRenderer(name, scene, home, output, binary) {
  const { revision } = run(home, 'replace', { base: 1, scene, label: name, select: [] }, binary)
  return function render(label, options) {
    const request = { revision, ...settings, ...options }
    const shot = run(home, 'render', request, binary)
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
}

export function dispersionStudy() {
  const scene = example('allegra')
  scene.name = 'Ice blue study'
  scene.materials.stone.color = '#b3e2ff'
  scene.materials.stone.dispersion = 0.044
  scene.materials.metal.color = '#edba66'
  scene.camera.eye = [-15, -32, 9]
  scene.camera.span = 14
  return scene
}
