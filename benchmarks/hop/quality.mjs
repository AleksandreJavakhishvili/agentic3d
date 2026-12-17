import { mkdtempSync, readFileSync, rmSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PNG } from 'pngjs'
import { run } from '../native-cli.mjs'
const home = mkdtempSync(join(tmpdir(), 'hop-quality-'))
const scene = JSON.parse(readFileSync(new URL('./scene.json', import.meta.url)))
function render(name, options) {
  const shot = run(home, 'render', { width: 320, height: 240, time: 0.5, samples: 8, ...options })
  if (name) copyFileSync(shot.png, new URL('./' + name + '.png', import.meta.url))
  return PNG.sync.read(readFileSync(shot.png)).data
}
try {
  run(home, 'replace', { base: 1, label: 'Revised', scene })
  const reference = render(null, { samples: 128, sampler: 'split' })
  for (const [name, opts] of Object.entries({
    raw: {},
    split: { sampler: 'split' },
    guided: { sampler: 'split', denoise: 'guided' },
  })) {
    const bytes = render(name, opts)
    let sum = 0
    for (let i = 0; i < bytes.length; i++) if (i % 4 !== 3) sum += (bytes[i] - reference[i]) ** 2
    console.log(name, Math.sqrt(sum / (320 * 240 * 3)))
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
