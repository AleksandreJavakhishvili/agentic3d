// Subtract a matched untextured image to isolate the pigment signal.
import { copyFileSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { run } from '../native-cli.mjs'

import { speaker, settings, channels } from './cone.mjs'
const scene = speaker(-210)
const plain = structuredClone(scene)
delete plain.materials.cone.grain
const home = mkdtempSync(join(tmpdir(), 'detail-'))

function pair(options) {
  return [2, 3].map((revision) => {
    const start = performance.now()
    const shot = run(home, 'render', { revision, ...settings, ...options })
    const ms = performance.now() - start
    if (revision === 2 && [38, 7431].includes(options.sampleSeed)) {
      const name = options.samples === 512 ? 'reference' : options.denoise || options.sampler || 'random'
      copyFileSync(shot.png, new URL(name + '.png', import.meta.url))
    }
    return { data: PNG.sync.read(readFileSync(shot.png)).data, ms }
  })
}
function score([image, flat], [reference, background]) {
  let power = 0,
    dot = 0,
    error = 0,
    deviation = 0,
    count = 0
  for (const i of channels) {
    const expected = reference.data[i] - background.data[i]
    const actual = image.data[i] - flat.data[i]
    power += expected ** 2
    dot += expected * actual
    error += (actual - expected) ** 2
    deviation += (image.data[i] - reference.data[i]) ** 2
    count++
  }
  if (!power) throw Error('No pigment signal')
  return {
    gain: dot / power,
    signal: Math.sqrt(power / count),
    signalError: Math.sqrt(error / count),
    rmse: Math.sqrt(deviation / count),
    ms: image.ms,
  }
}
try {
  run(home, 'replace', { base: 1, scene, label: 'Pigment' })
  run(home, 'replace', { base: 2, scene: plain, label: 'Control' })
  const ref = pair({ samples: 512, sampler: 'split', sampleSeed: 7431 })
  const rows = []
  for (const sampleSeed of [38, 89, 271, 423]) {
    const modes = [
      {},
      { sampler: 'paired' },
      { sampler: 'paired', denoise: 'smooth' },
      { sampler: 'paired', denoise: 'diffuse' },
    ]
    if ([89, 423].includes(sampleSeed)) modes.reverse()
    for (const mode of modes) {
      const options = { samples: 16, sampleSeed, ...mode }
      const row = { ...options, ...score(pair(options), ref) }
      console.error(row)
      rows.push(row)
    }
  }
  writeFileSync(new URL('results.json', import.meta.url), JSON.stringify(rows, null, 2) + '\n')
} finally {
  rmSync(home, { recursive: true, force: true })
}
