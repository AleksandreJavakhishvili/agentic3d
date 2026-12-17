// Compare native Rust host paths. Each backend also has its own unfiltered reference.
import { createHash } from 'node:crypto'
import { readFileSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir, cpus } from 'node:os'
import { join } from 'node:path'
import { binary } from '../native-cli.mjs'
import { edgeContrast } from './contrast.mjs'
import {
  settings,
  reference,
  seeds,
  createRenderer,
  example,
  dispersionStudy,
  referenceEdges,
  score,
  summarize,
} from './guided-helpers.mjs'

const output = process.argv[2]
if (output) mkdirSync(output, { recursive: true })
const scenes = []
const modes = {
  cpu: { backend: 'cpu', sampler: 'split' },
  metal: { backend: 'metal', sampler: 'split' },
  progressive: { backend: 'metal', sampler: 'progressive' },
}
const hash = createHash('sha256').update(readFileSync(binary)).digest('hex')
for (const [name, scene] of Object.entries({
  allegra: example('allegra'),
  dispersion: dispersionStudy(),
})) {
  const home = mkdtempSync(join(tmpdir(), 'metal-glass-'))
  try {
    const render = createRenderer(name, scene, home, output)
    const targets = {}
    for (const backend of ['cpu', 'metal']) {
      const { image } = render(backend + '-reference', { ...reference, backend })
      targets[backend] = { image, edges: referenceEdges(image) }
    }
    const trials = []
    const order = Object.keys(modes)
    const summary = {}
    for (const samples of [12, 48]) {
      for (const sampleSeed of seeds) {
        for (const mode of order) {
          const options = { ...modes[mode], sampleSeed, samples, denoise: 'guided' }
          const { image, elapsedMs } = render([mode, samples, sampleSeed].join('-'), options)
          const target = targets[options.backend]
          trials.push({
            samples,
            sampleSeed,
            mode,
            elapsedMs,
            ...score(image, target.image, target.edges),
            ...edgeContrast(image, target.image),
            cpuMse: score(image, targets.cpu.image, targets.cpu.edges).rgbMse,
          })
        }
        order.push(order.shift())
      }
      summary[samples] = summarize(
        trials.filter((t) => t.samples === samples),
        ['slope', 'mae', 'reversed', 'cpuMse'],
      )
    }
    const cross = score(targets.metal.image, targets.cpu.image, targets.cpu.edges)
    scenes.push({ name, referenceDifference: cross, summary, trials })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
console.log(
  JSON.stringify(
    { hash, host: cpus()[0].model, settings, reference, seeds, modes, denoise: 'guided', scenes },
    null,
    2,
  ),
)
