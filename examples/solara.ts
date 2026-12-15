import { Euler, Matrix4, Vector3 } from 'three'
import track from './canal-sprint.json' with { type: 'json' }
import source from '../benchmarks/coupe/agentic3d/scene.json' with { type: 'json' }
import { localPose } from '../src/pose.js'
import { sceneSchema } from '../src/schema.js'

// Reuse the original artist's assembly. Its local forward is -X and the
// vehicle controller drives along +Y. Preserve the existing course wheelbase.
export function solara() {
  const scene = sceneSchema.parse(track)
  const art = sceneSchema.parse(source)
  const parts = scene.parts!
  const car = scene.physics!.bodies.kart
  if (
    car.type !== 'dynamic' ||
    !car.vehicle ||
    !scene.game ||
    !('mode' in scene.game) ||
    scene.game.mode !== 'sandbox'
  )
    throw Error('Expected a drivable course')
  const vehicle = car.vehicle
  const removed = new Set(['kart'])
  for (const id of Object.keys(parts)) {
    let parent = parts[id].parent
    while (parent && !removed.has(parent)) parent = parts[parent]?.parent
    if (parent) removed.add(id)
  }
  removed.delete('kart')
  for (const id of removed) delete parts[id]
  const scale = 6 / 13
  const rotation = new Matrix4().makeRotationZ(-Math.PI / 2)
  const rest = 2.55
  vehicle.radius = 3.36 * scale
  vehicle.restLength = rest
  parts.kart.dimensions = [6.5, 16, 2.2]
  parts.kart.position[2] = rest + vehicle.radius
  parts.kart.material = 'rubber'
  scene.shapes = art.shapes
  for (const [name, material] of Object.entries(art.materials))
    scene.materials['auto_' + name] = material
  // Each tire starts a 24-part group including the rim, spokes and hub.
  const wheelRoots = new Map<number, string>()
  for (const [index, first] of [56, 31, 130, 105].entries()) {
    const wheel = vehicle.wheels[index]
    const visual = 'part' + first
    const tire = art.parts![visual]
    if (art.shapes?.[visual].kind !== 'lathe') throw Error('Expected tire ' + visual)
    wheel.mount = [tire.position[1] * scale, -tire.position[0] * scale, 0]
    wheel.visual = visual
    for (let i = 0; i < 24; i++) wheelRoots.set(first + i, visual)
  }
  const translate = new Vector3(0, 0, -rest - 3.32 * scale)
  for (const [id, part] of Object.entries(art.parts!)) {
    if (part.material === 'studio') continue
    const root = wheelRoots.get(Number(id.slice(4)))
    const child = root && root !== id
    const matrix = localPose(part)
    if (child) matrix.premultiply(localPose(art.parts![root]).invert())
    else matrix.premultiply(rotation)
    const position = new Vector3().setFromMatrixPosition(matrix).multiplyScalar(scale)
    if (!child) position.add(translate)
    const { x, y, z } = new Euler().setFromRotationMatrix(matrix)
    parts[id] = {
      ...part,
      parent: child ? root : 'kart',
      material: 'auto_' + part.material,
      position: position.toArray(),
      dimensions: new Vector3(...part.dimensions).multiplyScalar(scale).toArray(),
      rotation: [(x * 180) / Math.PI, (y * 180) / Math.PI, (z * 180) / Math.PI],
    }
  }
  scene.name = 'Solara • Canal Sprint'
  scene.game.follow = { axes: 'xy', offset: [0, 0, 0], deadZone: [0, 0, 0], halfLife: 0.045 }
  scene.camera = { ...scene.camera, eye: [-20, -121, 69], target: [-50, -68, 2], span: 72 }
  return scene
}
