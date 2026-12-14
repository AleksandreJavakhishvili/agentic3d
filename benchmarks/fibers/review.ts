import { readFileSync, writeFileSync } from 'node:fs'
import { evaluate, patch } from '../../src/scene.js'
import { joinSweeps } from '../../src/join-sweeps.js'
import { worldMesh } from '../../src/world-geometry.js'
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
const live = structuredClone(joined.scene)
live.fibers = {}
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
  const name = 'coat' + i
  const recipe = (live.fibers[name] = {
    source,
    seed: i + 17,
    count: i === 7 ? 7600 : 5100,
    length: 2.7,
    radius: 0.095,
    comb,
    bend: 1.15,
    variation: 0.38,
    spread: 0.34,
  })
  const { changes, areaMm2 } = growFibers(joined, { name, ...recipe })
  Object.assign((scene.assets ??= {}), changes.assets)
  Object.assign(scene.parts!, changes.parts)
  if (!process.argv.includes('--messages')) console.log(source, areaMm2)
}
const coated = evaluate(live)
const baked = evaluate(scene)
let maxError = 0
for (const name of Object.keys(live.fibers)) {
  const a = worldMesh(coated.model, name)
  const b = worldMesh(baked.model, name)
  if (
    a.points.length !== b.points.length ||
    a.indices.length !== b.indices.length ||
    a.indices.some((v, i) => v !== b.indices[i])
  )
    throw Error('Topology changed')
  a.points.forEach((p, i) => {
    maxError = Math.max(maxError, p.distanceTo(b.points[i]))
  })
}
if (!(maxError < 1e-8)) throw Error('Fiber positions changed')
if (process.argv.includes('--messages')) {
  process.stdout.write(
    JSON.stringify({
      base: [JSON.stringify(joined.scene)],
      live: [JSON.stringify(coated.scene)],
      baked: [JSON.stringify(baked.scene)],
      recipes: [JSON.stringify(coated.scene.fibers)],
    }),
  )
} else {
  const bytes = (frame: typeof joined) => Buffer.byteLength(JSON.stringify(frame.scene))
  console.log({ base: bytes(joined), live: bytes(coated), baked: bytes(baked), maxError })
  writeFileSync('../Pip fibers.json', JSON.stringify(coated.scene))
  const second = { label: 'Seeded fibers', png: (await traceImage(coated, settings)).png }
  writeFileSync('../Pip fibers.png', second.png)
  const first = { label: 'Continuous sweep', png: (await traceImage(joined, settings)).png }
  const pair = reviewPair(first, second)
  writeFileSync('../Pip fibers.html', pair.html)
  writeFileSync('../Pip fibers.glb', await glb(coated, { aspect: 1 }))
  console.log(pair.hashes)
}
