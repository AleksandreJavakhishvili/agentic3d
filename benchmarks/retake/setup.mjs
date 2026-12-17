import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepare } from '../catalog/setup.mjs'
import { fixture } from '../hop/setup.mjs'
import { run, binary } from '../native-cli.mjs'
export const options = {
  width: 320,
  height: 240,
  samples: 16,
  backend: 'cpu',
  time: 0.5,
  motion: { fps: 30 },
  sampleSeed: 37,
  sampler: 'split',
  denoise: 'diffuse',
  adaptive: false,
}
export const animation = {
  duration: 1,
  loop: false,
  tracks: [
    {
      target: 'parts.pip.position',
      keys: [
        { time: 0, value: [0, 0, 5] },
        { time: 0.5, value: [0, 0, 10] },
        { time: 1, value: [0, 0, 5] },
      ],
    },
  ],
}
export const draft = { camera: { eye: [28, -80, 27] } }
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const prior = process.env.AGENTIC3D_BASELINE
  const exe = prior || binary
  for (let i = 0; i < 2; i++) {
    const home = prepare(prior ? 'prior' : 'delivery', fixture(), 'hop')
    run(home, 'edit', { base: 2, label: 'Hop', changes: { animation }, deliver: options }, exe)
    run(home, 'edit', { base: 3, label: 'Camera adjustment', changes: draft }, exe)
    rmSync(join(home, 'renders'), { recursive: true })
    console.log(home)
  }
}
