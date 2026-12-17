// Generate matching camera/light/seed pairs using the Rust CLI.
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../native-cli.mjs'

const output = process.argv[2]
const settings = {
  width: 640,
  height: 480,
  samples: 96,
  sampler: 'progressive',
  toneMapping: 'filmic',
  denoise: 'guided',
  sampleSeed: 42,
}
for (const [name, material, distance] of [
  ['allegra', 'stone', 3],
  ['openwork', 'lagoon', 5],
]) {
  const home = mkdtempSync(join(tmpdir(), 'absorption-'))
  try {
    const scene = JSON.parse(readFileSync(new URL('../../examples/' + name + '.json', import.meta.url)))
    if (name === 'allegra') Object.assign(scene.materials.stone, { color: '#80baf0', dispersion: 0.035 })
    const { revision } = run(home, 'replace', { base: 1, label: 'Glass', scene, select: [] })
    for (const mode of output ? ['volume'] : ['legacy', 'volume']) {
      const request = { ...settings, revision }
      if (mode === 'volume')
        request.changes = { materials: { [material]: { attenuationDistance: distance } } }
      const shot = run(home, 'render', request)
      if (mode === 'legacy' && process.env.AGENTIC3D_BASELINE) {
        const prior = run(home, 'render', request, process.env.AGENTIC3D_BASELINE)
        assert.ok(readFileSync(prior.png).equals(readFileSync(shot.png)), 'legacy pixels changed')
      }
      const filename = name + '-' + mode + '.png'
      copyFileSync(shot.png, output ? join(output, filename) : new URL(filename, import.meta.url))
      console.log(name, mode, shot.elapsedMs)
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
