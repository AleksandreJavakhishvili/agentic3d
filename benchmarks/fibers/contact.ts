import { gapReader } from '../../src/surface-gap.js'
import { Triangle, Plane, Vector3, Matrix4 } from 'three'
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
const filtered = process.argv.includes('--avoid')
if (filtered) {
  const targets: Record<string, string[]> = {
    coat0: ['part28'],
    coat6: ['part12', 'part13'],
    coat7: ['part13'],
    coat8: ['part12'],
  }
  for (const [name, avoid] of Object.entries(targets)) layers[name].avoid = avoid
}
const frame = evaluate(scene)
if (filtered) {
  const gap = gapReader(frame.model)
  const control = evaluate(JSON.parse(readFileSync('../Pip contact.json', 'utf8')))
  // Independent convex half-space test. A positive surface gap alone
  // cannot distinguish outside from completely inside a solid.
  function buried(name: string, solid: string, model: typeof frame.model) {
    if (scene.parts![solid].shape !== 'sphere') throw Error('Expected a convex ellipsoid')
    const { points, indices } = worldMesh(model, solid)
    const planes: Plane[] = []
    for (let i = 0; i < indices.length; i += 3) {
      planes.push(
        new Triangle(points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]).getPlane(
          new Plane(),
        ),
      )
    }
    const vertices = worldMesh(model, name).points
    let inside = 0
    for (let i = 0; i < vertices.length; i += 7) {
      if (
        vertices.slice(i, i + 7).every((p) => planes.every((plane) => plane.distanceToPoint(p) <= 1e-8))
      )
        inside++
    }
    return inside
  }
  for (const [name, layer] of Object.entries(layers)) {
    if (!layer.avoid) continue
    const mesh = frame.model.meshes[frame.model.objects[name].mesh]
    const kept = mesh.positions.length / 21
    console.log(name, { kept, omitted: layer.count - kept })
    for (const solid of layer.avoid) {
      const { distance } = gap(name, solid)
      if (!(distance > 0)) throw Error('Groom crosses ' + solid)
      const previous = buried(name, solid, control.model)
      const current = buried(name, solid, frame.model)
      if (current) throw Error('Buried strands in ' + solid)
      console.log(name, solid, { distance, previous, current })
    }
  }
}

const { png } = await traceImage(frame, {
  width: 1024,
  height: 1024,
  samples: 192,
  backend: process.argv.includes('--cpu') ? 'cpu' : 'metal',
  denoise: true,
  sampler: 'progressive',
  toneMapping: 'filmic',
})
const base = filtered ? '../Pip groom' : '../Pip contact'
writeFileSync(base + '.png', png)
writeFileSync(base + '.json', JSON.stringify(scene))
writeFileSync(base + '.glb', await glb(frame))
writeFileSync(
  base + '.html',
  reviewPair(
    {
      label: filtered ? 'Contact and nap' : 'Original',
      png: readFileSync(filtered ? '../Pip contact.png' : '../Pip fibers.png'),
    },
    { label: filtered ? 'Filtered groom' : 'Contact and nap', png },
  ).html,
)
