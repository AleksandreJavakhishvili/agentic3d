import { readFileSync, writeFileSync } from 'node:fs'
import { evaluate, patch } from '../../src/scene.js'
import { joinSweeps } from '../../src/join-sweeps.js'
import { traceImage } from '../../src/tracer.js'
import { reviewPair } from '../../src/render-review.js'
import { glb } from '../../src/glb.js'
import type { Frame } from '../../src/types.js'

const input = JSON.parse(readFileSync('benchmarks/pip/round6/agentic3d/scene.json', 'utf8'))
const exposure = JSON.parse(readFileSync('benchmarks/exposure/metal.json', 'utf8'))[0].exposure
const original = evaluate({ ...input, exposure })
const parts = Array.from({ length: 7 }, (_, i) => 'part' + (5 + i))
const joined = evaluate(patch(original.scene, joinSweeps(original, parts, 'continuous')))
const backend = process.argv.includes('--cpu') ? 'cpu' : 'metal'
async function render(frame: Frame, label: string) {
  const { png } = await traceImage(frame, {
    width: 1024,
    height: 1024,
    samples: 64,
    backend,
    denoise: true,
    sampler: 'progressive',
    toneMapping: 'filmic',
  })
  const triangles = parts.reduce(
    (sum, k) => sum + frame.model.meshes[frame.model.objects[k].mesh].indices.length / 3,
    0,
  )
  console.log(label, triangles)
  return { label, png }
}
const first = await render(original, 'Independent tubes')
const second = await render(joined, 'Continuous sweep')
const pair = reviewPair(first, second)
for (const [ext, content] of Object.entries({
  html: pair.html,
  png: second.png,
  json: JSON.stringify(joined.scene),
  glb: await glb(joined, { aspect: 1 }),
})) {
  writeFileSync(new URL('../../../Pip continuous.' + ext, import.meta.url), content)
}
console.log(pair.hashes)
