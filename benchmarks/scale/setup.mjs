import { prepare } from '../catalog/setup.mjs'
import { run, binary } from '../native-cli.mjs'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
export const scene = JSON.parse(readFileSync(new URL('../../examples/assembly.json', import.meta.url)))
export const settings = {
  width: 192,
  height: 144,
  samples: 8,
  sampler: 'paired',
  sampleSeed: 73,
  denoise: 'smooth',
  toneMapping: 'filmic',
  adaptive: false,
  backend: 'cpu',
}
export const teal = '#128b88'
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const mode of ['prior', 'delivery', 'delivery', 'prior']) {
    const home = prepare(mode, scene, 'lamp')
    run(
      home,
      'render',
      {
        ...settings,
        variants: [
          {},
          ...['#ad528b', teal, '#e3be55'].map((color) => ({ materials: { shell: { color } } })),
        ],
      },
      mode === 'prior' ? process.env.AGENTIC3D_BASELINE : binary,
    )
    console.log(home)
  }
}
