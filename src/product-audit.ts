import { NodeIO, type Mesh, type Animation, type Node } from '@gltf-transform/core'
import { KHRMaterialsIOR, KHRMaterialsTransmission } from '@gltf-transform/extensions'
import { Matrix4 } from 'three'
import { meshPacket, type IndexedModel } from './mesh-packet.js'
import { productNames, type productSelection } from './product.js'
import { supportState } from './support.js'
import type { Model } from './types.js'

type Report = ReturnType<typeof productSelection>['report']
type Placement = { planeZ: number; tolerance: number; verifiedContacts?: string[] }

// The exported loop uses glTF LINEAR quaternion interpolation. Checking
// each adjacent quarter turn around world Y rules out a tilting support
// plane between keys without sampling every vertex at every playback time.
function verifyRotation(animations: Animation[], roots: Node[], seconds?: number) {
  if (seconds === undefined) {
    if (animations.length) throw Error('Unexpected animated product')
    return
  }
  const channels = animations[0]?.listChannels()
  const channel = channels?.[0]
  if (
    animations.length !== 1 ||
    channels?.length !== 1 ||
    roots.length !== 1 ||
    channel.getTargetNode() !== roots[0] ||
    channel.getTargetPath() !== 'rotation'
  )
    throw Error('Expected a single turntable root rotation')
  const sampler = channel.getSampler()
  const input = sampler?.getInput()
  const output = sampler?.getOutput()
  if (
    sampler?.getInterpolation() !== 'LINEAR' ||
    input?.getType() !== 'SCALAR' ||
    output?.getType() !== 'VEC4' ||
    input.getCount() !== 5 ||
    output.getCount() !== 5
  )
    throw Error('Invalid turntable key layout')
  for (let i = 0; i <= 4; i++) {
    const [x, y, z, w] = output.getElement(i, [0, 0, 0, 0])
    const angle = (i * Math.PI) / 4
    const error = Math.hypot(x, z, y - Math.sin(angle), w - Math.cos(angle))
    if (!(error <= 1e-6) || input.getScalar(i) !== Math.fround((i * seconds) / 4))
      throw Error('Invalid turntable key ' + i)
  }
  return input.getScalar(4)
}

// Read back our own single-primitive products. Never infer bounds from the
// exporter's accessor metadata, which can include unused vertices.
export async function verifyProduct(
  bytes: Uint8Array,
  source: Model,
  report: Report,
  placement?: Placement,
  module?: WebAssembly.Module,
) {
  const io = new NodeIO().registerExtensions([KHRMaterialsIOR, KHRMaterialsTransmission])
  const root = (await io.readBinary(bytes)).getRoot()
  const scene = root.getDefaultScene()
  if (!scene || root.listCameras().length) throw Error('Expected a product scene without cameras')
  const turntableSeconds = verifyRotation(
    root.listAnimations(),
    scene.listChildren(),
    report.turntableSeconds,
  )
  const names = productNames(source, report)
  const missing = new Set(names)
  const decoded: IndexedModel = { objects: Object.create(null), meshes: Object.create(null) }
  const ids = new Map<Mesh, string>()
  let triangles = 0
  scene.traverse((node) => {
    const mesh = node.getMesh()
    if (!mesh) return
    const name = node.getName()
    if (!missing.delete(name)) throw Error('Unexpected product instance: ' + name)
    const primitives = mesh.listPrimitives()
    const primitive = primitives[0]
    if (primitives.length !== 1 || primitive.getMode() !== 4)
      throw Error('Expected one triangle primitive: ' + name)
    const material = source.objects[name].material
    if (primitive.getMaterial()?.getName() !== material)
      throw Error('Product material mismatch: ' + name)
    let key = ids.get(mesh)
    if (key === undefined) {
      key = String(ids.size)
      ids.set(mesh, key)
      const position = primitive.getAttribute('POSITION')
      const positions = position?.getArray()
      const indices = primitive.getIndices()?.getArray()
      if (!positions || !indices || position?.getType() !== 'VEC3')
        throw Error('Invalid product geometry: ' + name)
      decoded.meshes[key] = { positions, indices }
    }
    decoded.objects[name] = { mesh: key, material, matrix: node.getWorldMatrix() }
    triangles += decoded.meshes[key].indices.length / 3
  })
  if (missing.size) throw Error('Missing product instance: ' + missing.values().next().value)
  if (report.detail && triangles !== report.detail.triangles)
    throw Error('Product triangle count mismatch')
  // glTF metres, Y up -> engineering millimetres, Z up.
  const view = new Matrix4().set(1000, 0, 0, 0, 0, 0, -1000, 0, 0, 1000, 0, 0, 0, 0, 0, 1)
  const batch = meshPacket(decoded, names, { kernel: 'mesh_extents_v1', view, module })
  if (batch.run() !== 0) throw Error('Invalid encoded product triangles')
  let bottom = Infinity,
    top = -Infinity
  const required = new Set(placement?.verifiedContacts)
  const contacts: { name: string; clearanceMm: number }[] = []
  for (const [i, name] of names.entries()) {
    const low = batch.packet[i * 8 + 2]
    bottom = Math.min(bottom, low)
    top = Math.max(top, batch.packet[i * 8 + 5])
    if (placement && required.delete(name)) {
      const clearanceMm = low - placement.planeZ * report.scale
      const state = supportState(clearanceMm, placement.tolerance * report.scale)
      if (state !== 'contact')
        throw Error('Exported contact ' + state + ': ' + name + ' (' + clearanceMm + ' mm)')
      contacts.push({ name, clearanceMm })
    }
  }
  if (required.size) throw Error('Missing exported contact: ' + required.values().next().value)
  const heightMm = top - bottom
  const heightErrorMm = heightMm - (report.heightMm ?? report.sourceHeightMm)
  if (Math.abs(heightErrorMm) > Math.max(0.001, heightMm * 1e-6))
    throw Error('Product height mismatch: ' + heightErrorMm + ' mm')
  return {
    instances: names.length,
    triangles,
    heightMm,
    heightErrorMm,
    contacts,
    ...(turntableSeconds !== undefined && { turntableSeconds }),
  }
}
