import type { GLTF } from '@gltf-transform/core'
import { Color, Quaternion, Matrix4, Box3, Vector3 } from 'three'
import { z } from 'zod'
import { basis, rotationOf } from './optics.js'
import { sceneSchema } from './schema.js'
import type { Scene, Model } from './types.js'

export const aspectSchema = z
  .number()
  .min(1 / 64)
  .max(64)
const shotSchema = sceneSchema
  .pick({ camera: true, lights: true, environment: true, exposure: true })
  .extend({
    version: z.literal(1),
    aspect: aspectSchema,
  })
const axis = new Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2)
export const modelBasis = { scale: [0.001, 0.001, 0.001], rotation: axis.toArray() }

export function pose(position: number[], target: number[], roll?: number) {
  const [x, y, z] = position
  return {
    translation: [x / 1000, z / 1000, -y / 1000],
    rotation: rotationOf(basis(position, target, roll))
      .premultiply(axis)
      .normalize()
      .toArray(),
  }
}
export function sceneShot({ camera, lights, environment, exposure }: Scene, aspect = 4 / 3) {
  return shotSchema.parse({ version: 1, aspect, camera, lights, environment, exposure })
}
export function addShot(doc: GLTF.IGLTF, scene: Scene, aspect: number) {
  const shot = sceneShot(scene, aspect)
  const { camera, lights } = shot
  const { eye, target, span } = camera
  doc.scenes![0].extras = { agentic3dShot: shot }
  function attach(node: GLTF.INode) {
    const index = doc.nodes!.push(node) - 1
    doc.scenes![0].nodes!.push(index)
    return index
  }
  // Native span is the full vertical frame in millimetres. Camera nodes
  // live outside the scaled model root because glTF ignores camera scale.
  const ymag = span / 2000
  doc.cameras = [
    {
      name: 'Studio',
      type: 'orthographic',
      orthographic: { xmag: ymag * aspect, ymag, znear: 1e-8, zfar: 100 },
    },
  ]
  const lightNodes = new Map<string, number>()
  const cameraNode = attach({ name: 'Studio camera', camera: 0, ...pose(eye, target) })
  const emitters = Object.entries(lights).map(([name, l], light) => {
    lightNodes.set(
      name,
      attach({
        name,
        ...pose(l.position, l.target ?? [0, 0, 0], l.roll),
        extensions: { KHR_lights_punctual: { light } },
      }),
    )
    // A wide spot approximates the panel's forward emission. Convert
    // inverse square attenuation from mm to m. Power is scene-relative.
    return {
      name,
      type: 'spot',
      color: new Color(l.color).toArray(),
      intensity: l.power / (Math.PI * 1e6),
      spot: { innerConeAngle: 0, outerConeAngle: Math.PI / 2 },
    }
  })
  if (emitters.length) {
    doc.extensions = { ...doc.extensions, KHR_lights_punctual: { lights: emitters } }
    ;(doc.extensionsUsed ??= []).push('KHR_lights_punctual')
  }
  return { camera: cameraNode, lights: lightNodes }
}

// Only decode the JSON chunk. Never follow external resources.
export function readShot(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u32 = (i: number) => view.getUint32(i, true)
  if (
    bytes.length < 20 ||
    u32(0) !== 0x46546c67 ||
    u32(4) !== 2 ||
    u32(8) !== bytes.length ||
    u32(16) !== 0x4e4f534a ||
    u32(12) % 4 ||
    u32(12) > bytes.length - 20
  )
    throw Error('Invalid GLB 2.0 header')
  const doc = JSON.parse(
    new TextDecoder('utf8', { fatal: true }).decode(bytes.subarray(20, 20 + u32(12))),
  )
  const extras = doc?.scenes?.[doc.scene ?? 0]?.extras
  const shot = extras?.agentic3dShot ?? extras?.exploratiumShot
  if (!shot) throw Error('GLB lacks Agentic3D shot metadata')
  return shotSchema.parse(shot)
}

// Fit in the camera's coordinate system so a tall portrait and a wide
// product shot share the same framing rule, including rotated children.
export function fitShot(shot: z.infer<typeof shotSchema>, model: Model, fill: number) {
  if (!(fill > 0 && fill <= 1)) throw Error('Fill must be in (0, 1]')
  const { camera, aspect } = shot
  const { right, up, forward } = basis(camera.eye, camera.target)
  const axes = new Matrix4().makeBasis(right, up, forward)
  const project = axes.clone().transpose()
  const bounds = new Box3(),
    point = new Vector3(),
    matrix = new Matrix4()
  for (const instance of Object.values(model.objects)) {
    matrix.fromArray(instance.matrix).premultiply(project)
    const { positions } = model.meshes[instance.mesh]
    for (let i = 0; i < positions.length; i += 3)
      bounds.expandByPoint(point.fromArray(positions, i).applyMatrix4(matrix))
  }
  const size = bounds.getSize(new Vector3())
  const span = Math.max(size.y, size.x / aspect) / fill
  if (!(span > 0)) throw Error('Model has no projected extent')
  const scale = span / camera.span
  const target = bounds.getCenter(new Vector3()).applyMatrix4(axes)
  const origin = new Vector3(...camera.target)
  function move(position: number[]) {
    return new Vector3().fromArray(position).sub(origin).multiplyScalar(scale).add(target).toArray()
  }
  const distance = Math.max(new Vector3(...camera.eye).distanceTo(origin) * scale, size.z / 2 + span)
  const eye = target.clone().addScaledVector(forward, -distance)
  const lights = Object.fromEntries(
    Object.entries(shot.lights).map(([id, l]) => [
      id,
      {
        ...l,
        position: move(l.position),
        target: move(l.target ?? [0, 0, 0]),
        size: l.size * scale,
        height: (l.height ?? l.size) * scale,
        power: l.power * scale * scale,
      },
    ]),
  )
  return shotSchema.parse({
    ...shot,
    lights,
    camera: { eye: eye.toArray(), target: target.toArray(), span },
  })
}
