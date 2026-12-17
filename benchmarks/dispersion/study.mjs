// Run on both revisions using the same inputs. Keep reference generation
// independent of the trial seeds and use the same reference for both revisions.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [output, backend, source = '.', reference] = process.argv.slice(2)
const load = (path) => import(pathToFileURL(resolve(source, path)))
const { evaluate } = await load('src/scene.ts')
const { traceImage } = await load('src/tracer.ts')
const dir = join(output, backend)
mkdirSync(dir, { recursive: true })
const settings = {
  width: 192,
  height: 144,
  sampler: 'progressive',
  toneMapping: 'filmic',
  denoise: false,
  backend,
}
for (const name of ['allegra', 'openwork']) {
  const scene = JSON.parse(readFileSync(new URL('../../examples/' + name + '.json', import.meta.url)))
  if (name === 'allegra') {
    Object.assign(scene.materials.stone, { dispersion: 0.035, attenuationDistance: 3, color: '#80baf0' })
    scene.camera.target = [0, -7, 0]
    scene.camera.eye = [4, -47, 24]
    scene.camera.span = 6
  } else {
    scene.materials.lagoon.attenuationDistance = 5
    scene.camera.target = [0, 0, 3]
    scene.camera.eye = [24, -52.4, 114]
    scene.camera.span = 11
  }
  const frame = evaluate(scene)
  const render = async (seed, samples, id) => {
    const r = await traceImage(frame, { ...settings, samples, sampleSeed: seed })
    if (r.backend !== backend) throw Error('Wrong backend')
    writeFileSync(join(dir, name + '-' + id + '.png'), r.png)
  }
  if (reference === 'reference') await render(419, 510, 'reference')
  for (const seed of [11, 42, 93]) await render(seed, 48, seed)
  console.log(backend, name, dir)
}
