import { Plane, Vector3, Matrix4 } from 'three'
import { readFileSync, writeFileSync } from 'node:fs'
import { evaluate, patch } from '../../src/scene.js'
import { support } from '../../src/support.js'
import { worldMesh } from '../../src/world-geometry.js'
import { traceImage } from '../../src/tracer.js'
import { glb } from '../../src/glb.js'
import { reviewPair } from '../../src/render-review.js'

const original = evaluate(JSON.parse(readFileSync('../Pip fibers.json', 'utf8')))
const planeZ = Math.max(...worldMesh(original.model, 'part4').points.map((p) => p.z))
const objects = ['part17', 'part24']
const fit = support(original, { objects, planeZ, tolerance: 0.001, seat: true }, original.scene)
const scene = patch(original.scene, fit.fit!.changes)
const layers = scene.fibers!
for (const layer of Object.values(layers)) {
  const pose = new Matrix4().fromArray(original.model.objects[layer.source].matrix)
  const inverse = new Matrix4().extractRotation(pose).copyPosition(pose).invert()
  const local = new Plane(new Vector3(0, 0, 1), -planeZ).applyMatrix4(inverse)
  layer.supportPlane = { normal: local.normal.toArray(), offsetMm: -local.constant }
}
function contact(frame: typeof original) {
  return [...objects, ...Object.keys(original.scene.fibers!)].map((name) => {
    const heights = worldMesh(frame.model, name).points.map((p) => p.z - planeZ)
    return { name, minimum: Math.min(...heights), below: heights.filter((h) => h < -1e-8).length }
  })
}
const before = contact(original)
const after = contact(evaluate(scene))
if (after.some((o) => o.minimum < -1e-8)) throw Error('Penetration')
console.table(before.slice(0, 4))
console.table(after.slice(0, 4))
// Art pass. Place the badge rays in front of the domed cap.
for (const id of [175, 176, 177, 179, 180, 181]) scene.parts!['part' + id].position[1] = -35
// Short nap over the camera-facing side of the cheeks and forehead.
for (const [i, id] of [123, 124, 125, 126, 143, 144, 161].entries()) {
  layers['nap' + i] = {
    source: 'part' + id,
    count: i < 2 ? 9000 : 5500,
    seed: 101 + i,
    length: 0.85,
    radius: 0.065,
    mask: { axis: [0, -1, 0], minDot: 0 },
    comb: [0, 0, -1],
    bend: 0.75,
    spread: 0.32,
    variation: 0.25,
  }
}
const frame = evaluate(scene)
const { png } = await traceImage(frame, {
  width: 1024,
  height: 1024,
  samples: 192,
  backend: process.argv.includes('--cpu') ? 'cpu' : 'metal',
  denoise: true,
  sampler: 'progressive',
  toneMapping: 'filmic',
})
const base = '../Pip contact'
writeFileSync(base + '.png', png)
writeFileSync(base + '.json', JSON.stringify(scene))
writeFileSync(base + '.glb', await glb(frame))
writeFileSync(
  base + '.html',
  reviewPair(
    { label: 'Original', png: readFileSync('../Pip fibers.png') },
    { label: 'Contact and nap', png },
  ).html,
)
