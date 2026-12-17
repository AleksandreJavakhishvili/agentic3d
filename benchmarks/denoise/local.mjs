import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import {
  example,
  createRenderer,
  seeds,
  reference,
  maskedRgbMse,
  score,
  referenceEdges,
  summarize,
} from './guided-helpers.mjs'

const output = process.argv[2]
mkdirSync(output, { recursive: true })
const modes = {
  raw: { sampler: 'random', denoise: false },
  guided: { sampler: 'progressive', denoise: 'guided' },
  split: { sampler: 'split', denoise: 'guided' },
}
const results = {}
for (const [name, id, color] of [
  ['assembly', 'stem', '#b9a076'],
  ['native-tray', 'stop', '#9dacc0'],
  ['openwork', 'star7Seat', '#adcaff'],
]) {
  const home = mkdtempSync(join(tmpdir(), 'local-review-'))
  try {
    const scene = example(name)
    const part = scene.parts[id]
    const before = createRenderer(name, scene, join(home, 'before'), output)
    scene.materials.special = { ...scene.materials[part.material], color }
    part.material = 'special'
    const after = createRenderer(name + '-edit', scene, join(home, 'after'), output)
    const pair = (key, options) => [before(key, options), after(key, options)]
    const refs = pair('ref', reference).map((r) => r.image)
    const edges = referenceEdges(refs[1])
    const mask = []
    for (let i = 0; i < refs[0].data.length; i += 4) {
      if ([0, 1, 2].some((c) => Math.abs(refs[0].data[i + c] - refs[1].data[i + c]) >= 24)) mask.push(i)
    }
    assert.ok(mask.length > 0)
    const trials = []
    for (const sampleSeed of seeds)
      for (const [method, options] of Object.entries(modes)) {
        const [a, b] = pair(method + sampleSeed, { ...options, samples: 8, sampleSeed })
        trials.push({
          mode: method,
          sampleSeed,
          elapsedMs: a.elapsedMs + b.elapsedMs,
          ...score(b.image, refs[1], edges),
          local: maskedRgbMse(b.image, refs[1], mask),
        })
      }
    results[name] = { id, color, pixels: mask.length, trials, summary: summarize(trials, ['local']) }
    writeFileSync(join(output, 'scores.json'), JSON.stringify(results, null, 2) + '\n')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
