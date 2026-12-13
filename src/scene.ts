import { z } from 'zod'
import { sceneSchema, patchSchema, torusParameters } from './schema.js'
import { serialize } from './geometry.js'
import {
  BoxGeometry,
  CylinderGeometry,
  SphereGeometry,
  ConeGeometry,
  Euler,
  Matrix4,
  Vector3,
  TorusGeometry,
} from 'three'
import { ring, ringParameters } from './ring.js'
import type { Model, Scene } from './types.js'

function torus(params: Record<string, number>): Model {
  const { radius, tube } = torusParameters.parse(params)
  if (tube >= radius) throw Error('Tube must be smaller than radius')
  const g = new TorusGeometry(radius, tube, 48, 128)
  return {
    meshes: { form: serialize(g) },
    objects: { form: { mesh: 'form', material: 'surface', matrix: new Matrix4().toArray() } },
  }
}
const generators = {
  assembly: { schema: z.strictObject({}), generate: (): Model => ({ meshes: {}, objects: {} }) },
  'eternity-band': { schema: ringParameters, generate: ring },
  torus: { schema: torusParameters, generate: torus },
}
export function patch(scene: Scene, changes: z.infer<typeof patchSchema>) {
  const next = structuredClone(scene)
  for (const [key, value] of Object.entries(changes)) {
    if (key === 'parts' && changes.parts) {
      const parts = (next.parts ??= {})
      for (const [id, fields] of Object.entries(changes.parts)) {
        if (fields === null) delete parts[id]
        else Object.assign(parts, { [id]: { ...parts[id], ...fields } })
      }
    } else if (key === 'lights' || key === 'materials') {
      for (const [id, fields] of Object.entries(value))
        Object.assign(next[key], { [id]: { ...next[key][id], ...fields } })
    } else if (key === 'camera' || key === 'parameters') Object.assign(next[key], value)
    else Object.assign(next, { [key]: value })
  }
  return next
}
const primitives = {
  box: () => new BoxGeometry(),
  sphere: () => new SphereGeometry(0.5, 48, 32),
  cylinder: () => new CylinderGeometry(0.5, 0.5, 1, 64).rotateX(Math.PI / 2),
  cone: () => new ConeGeometry(0.5, 1, 64).rotateX(Math.PI / 2),
}
export function evaluate(input: unknown) {
  const scene = sceneSchema.parse(input)
  const { eye, target } = scene.camera
  if (Math.hypot(...eye.map((v, i) => v - target[i])) < 0.001)
    throw Error('Camera eye and target coincide')
  const generator = generators[scene.generator]
  scene.parameters = generator.schema.parse(scene.parameters)
  const model = generator.generate(scene.parameters)
  if (Object.keys(scene.parts ?? {}).length > 512) throw Error('Limit of 512 parts exceeded')
  for (const [name, part] of Object.entries(scene.parts ?? {})) {
    if (Object.hasOwn(model.objects, name)) throw Error('Duplicate object ' + name)
    const mesh = 'primitive-' + part.shape
    model.meshes[mesh] ??= serialize(primitives[part.shape]())
    const [x, y, z] = (part.rotation ?? [0, 0, 0]).map((deg) => (deg * Math.PI) / 180)
    const matrix = new Matrix4()
      .makeRotationFromEuler(new Euler(x, y, z))
      .scale(new Vector3(...part.dimensions))
      .setPosition(...part.position)
    model.objects[name] = { mesh, material: part.material, matrix: matrix.toArray() }
  }
  if (!Object.keys(model.objects).length) throw Error('Add at least one part to the assembly')
  for (const o of Object.values(model.objects)) {
    if (!Object.hasOwn(scene.materials, o.material)) throw Error('Missing material ' + o.material)
  }
  return { scene, model }
}
export function describeGenerators() {
  return Object.fromEntries(
    Object.entries(generators).map(([k, g]) => [k, z.toJSONSchema(g.schema, { io: 'input' })]),
  )
}
