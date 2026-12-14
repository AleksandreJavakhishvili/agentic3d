import { readFileSync, writeFileSync } from 'node:fs'
import { evaluate, patch } from '../../src/scene.js'
import { joinSweeps } from '../../src/join-sweeps.js'
import { growFibers } from '../../src/sdk.js'
import { Matrix4, Vector3 } from 'three'
import { traceImage } from '../../src/tracer.js'
import { reviewPair } from '../../src/render-review.js'
import { glb } from '../../src/glb.js'

const input = JSON.parse(readFileSync('benchmarks/pip/round6/agentic3d/scene.json', 'utf8'))
const exposure = JSON.parse(readFileSync('benchmarks/exposure/metal.json', 'utf8'))[0].exposure
const original = evaluate({ ...input, exposure })
const parts = Array.from({ length: 7 }, (_, i) => 'part' + (5 + i))
const joined = evaluate(patch(original.scene, joinSweeps(original, parts, 'continuous')))
const settings = {
  width: 1024,
  height: 1024,
  samples: 64,
  backend: process.argv.includes('--cpu') ? ('cpu' as const) : ('metal' as const),
  denoise: true,
  sampler: 'progressive' as const,
  toneMapping: 'filmic' as const,
}
const scene = structuredClone(joined.scene)
const profile = scene.shapes!.continuous
if (profile.kind !== 'sweep') throw Error('Expected sweep')
// Include the two overlapping ellipsoids forming the tip.
for (const [i, source] of [...parts, 'part12', 'part13'].entries()) {
  const [start, end] = scene.parts![source].sweepSpans ?? scene.parts![parts.at(-1)!].sweepSpans!
  const delta = profile.path[end].map((v, j) => v - profile.path[start][j])
  const inverse = new Matrix4()
    .extractRotation(new Matrix4().fromArray(joined.model.objects[source].matrix))
    .transpose()
  const comb = new Vector3().fromArray(delta).transformDirection(inverse).toArray()
  const { changes, areaMm2 } = growFibers(joined, {
    source,
    name: 'coat' + i,
    seed: i + 17,
    count: i === 7 ? 7600 : 5100,
    length: 2.7,
    radius: 0.095,
    comb,
    bend: 1.15,
    variation: 0.38,
    spread: 0.34,
  })
  Object.assign((scene.assets ??= {}), changes.assets)
  Object.assign(scene.parts!, changes.parts)
  console.log(source, areaMm2)
}
const coated = evaluate(scene)
const second = { label: 'Seeded fibers', png: (await traceImage(coated, settings)).png }
writeFileSync('../Pip fibers.png', second.png)
const first = { label: 'Continuous sweep', png: (await traceImage(joined, settings)).png }
const pair = reviewPair(first, second)
writeFileSync('../Pip fibers.html', pair.html)
writeFileSync('../Pip fibers.glb', await glb(coated, { aspect: 1 }))
console.log(pair.hashes)
