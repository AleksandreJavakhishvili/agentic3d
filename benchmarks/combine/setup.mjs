import { prepare } from '../catalog/setup.mjs'
import { run, binary } from '../native-cli.mjs'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
export const scene = JSON.parse(readFileSync(new URL('../../examples/openwork.json', import.meta.url)))
export const amethyst = {
  materials: { lagoon: { color: '#bc72fa' }, gold: { color: '#ecc1ad' } },
  camera: { eye: [-24, -55, 120], span: 48 },
  exposure: 0.85,
}
export const sunset = {
  lights: {
    key: { color: '#ffd0ae', position: [-44, -5, 57], power: 7200 },
    rim: { power: 8800 },
    strip: { color: '#ffe7ac' },
    spark: { power: 250 },
  },
  environment: { strength: 0.67, yaw: 45 },
  exposure: 0.25,
}
export const settings = {
  width: 160,
  height: 144,
  samples: 8,
  sampler: 'split',
  sampleSeed: 17,
  denoise: 'guided',
  toneMapping: 'filmic',
  adaptive: false,
  backend: 'cpu',
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const mode of ['prior', 'delivery', 'delivery', 'prior']) {
    const home = prepare(mode, scene, 'review-pendant')
    const exe = mode === 'prior' ? process.env.AGENTIC3D_BASELINE : binary
    run(home, 'render', { ...settings, label: 'Amethyst', changes: amethyst }, exe)
    run(home, 'render', { width: 144, height: 144, samples: 8, label: 'Sunset', changes: sunset }, exe)
    console.log(home)
  }
}
