import { readFileSync, copyFileSync, mkdtempSync, rmSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { run, binary } from '../native-cli.mjs'
const cases = {
  ...(process.env.COMPARE_STUDIO
    ? { hop: '../hop/scene.json', lamp: '../lamp/agentic3d-edit/scene.json' }
    : {}),
  bird1: '../songbird/agentic3d-1/revised.json',
  bird2: '../songbird/agentic3d-2/revised.json',
  speaker: '../../examples/stereo.json',
  pendant: '../../examples/openwork.json',
}
const dir = process.env.COMPARE_STUDIO ? '.local/matte' : '.local/gloss'
mkdirSync(dir, { recursive: true })
const ref = process.argv[2] === 'reference'
const exe = process.env.AGENTIC3D_CANDIDATE || binary
for (const [name, path] of Object.entries(cases)) {
  if (process.env.SCENE && process.env.SCENE !== name) continue
  const home = mkdtempSync(join(tmpdir(), 'gloss-'))
  try {
    const scene = JSON.parse(readFileSync(new URL(path, import.meta.url)))
    run(home, 'replace', { base: 1, scene, label: 'Test' }, exe)
    for (const seed of ref ? [7431] : [0, 89]) {
      const modes = ref ? ['reference'] : process.argv.slice(2)
      for (const mode of seed === 89 ? modes.reverse() : modes) {
        const samples = ref ? 512 : 32
        const backend = process.env.BACKEND || 'cpu'
        const dest = join(dir, [name, backend, mode, seed].join('-') + '.png')
        if (ref && existsSync(dest)) continue
        const size = name.startsWith('bird') ? 512 : 320
        const start = performance.now()
        const receipt = run(
          home,
          'render',
          {
            samples,
            width: size,
            height: size,
            sampleSeed: seed,
            sampler: ref ? 'split' : 'paired',
            backend,
            denoise: ref ? false : mode === 'previous' ? 'studio' : mode,
          },
          exe,
        )
        console.log(name, seed, mode, performance.now() - start)
        copyFileSync(receipt.png, dest)
      }
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
