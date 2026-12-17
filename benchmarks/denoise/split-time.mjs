// Give the single-path sampler more camera samples to offset the split cost.
import { createHash } from 'node:crypto'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { binary } from '../native-cli.mjs'
import {
  createRenderer,
  dispersionStudy,
  example,
  reference,
  referenceEdges,
  score,
  settings,
  summarize,
} from './guided-helpers.mjs'
import { edgeContrast } from './contrast.mjs'

const samples = { progressive: Number(process.argv[2] ?? 24), split: 21 }
const scenes = []
const sha256 = createHash('sha256').update(readFileSync(binary)).digest('hex')
for (const [name, scene] of Object.entries({
  allegra: example('allegra'),
  dispersion: dispersionStudy(),
})) {
  const home = mkdtempSync(join(tmpdir(), 'split-time-'))
  try {
    const render = createRenderer(name, scene, home, undefined)
    const target = render('reference', reference).image
    const edges = referenceEdges(target)
    const order = Object.keys(samples)
    const trials = []
    for (const sampleSeed of [4, 5, 6, 7, 8, 9]) {
      for (const mode of order) {
        const { image, elapsedMs } = render(mode, {
          samples: samples[mode],
          denoise: 'guided',
          sampler: mode,
          sampleSeed,
        })
        trials.push({
          mode,
          sampleSeed,
          elapsedMs,
          ...score(image, target, edges),
          ...edgeContrast(image, target),
        })
      }
      order.reverse()
    }
    scenes.push({ name, summary: summarize(trials, ['slope', 'reversed', 'mae']), trials })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
console.log(JSON.stringify({ sha256, settings, reference, samples, denoise: 'guided', scenes }, null, 2))
