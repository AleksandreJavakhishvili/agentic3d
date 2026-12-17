// Orthographic rays cover the same surfaces at both distances.
import { run, binary } from '../native-cli.mjs'
import { PNG } from 'pngjs'
import { readFileSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { speaker, settings, channels } from './cone.mjs'
function test(executable, backend, label) {
  const h = mkdtempSync(join(tmpdir(), 'cone-'))
  try {
    let base = 1
    const [near, far] = [-70, -800].map((y) => {
      const scene = speaker(y)
      delete scene.materials.cone.grain
      run(h, 'replace', { scene, base: base++, label: 'Test' }, executable)
      const shot = run(
        h,
        'render',
        { ...settings, samples: 32, sampleSeed: 7431, sampler: 'split', backend },
        executable,
      )
      if (shot.backend !== backend) throw Error('Unexpected backend')
      if (y === -800 && label) copyFileSync(shot.png, new URL(label + '.png', import.meta.url))
      return PNG.sync.read(readFileSync(shot.png)).data
    })
    let count = 0,
      error = 0,
      large = 0
    for (const j of channels) {
      const diff = near[j] - far[j]
      error += diff * diff
      if (Math.abs(diff) > 8) large++
      count++
    }
    return { backend, count, rmse: Math.sqrt(error / count), large }
  } finally {
    rmSync(h, { recursive: true, force: true })
  }
}
const backend = process.argv[2] ?? 'cpu'
if (!['cpu', 'metal'].includes(backend)) throw Error('Expected cpu or metal')
if (process.argv[3]) console.log(test(process.argv[3], backend, backend + '-before'))
const current = test(binary, backend, process.argv[3] ? backend + '-after' : null)
console.log(current)
if (!(current.rmse < 0.5)) throw Error('Camera distance changed paper shading')
