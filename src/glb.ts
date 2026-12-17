import { z } from 'zod'
import { sha256 } from './digest.js'
import { productSelection, type ProductOptions } from './product.js'
import { bakeMotion, type BakeOptions } from './glb-motion.js'
import { sampleScene } from './animation.js'
import type { GLTF } from '@gltf-transform/core'
import { Color } from 'three'
import { addShot, modelBasis } from './shot.js'
import type { Frame } from './types.js'

import type { CaptureSource } from './timeline.js'
import { interchangeSchema, resolveInterchange } from './interchange.js'
export { interchangeSchema }
export type ExportOptions = CaptureSource & {
  interchange?: z.input<typeof interchangeSchema>
  product?: ProductOptions
  shot?: boolean
  aspect?: number
  motion?: BakeOptions
}
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const aligned = (n: number) => Math.ceil(n / 4) * 4

// Pack typed arrays directly into a single aligned binary chunk.
function pack(doc: GLTF.IGLTF, arrays: ArrayBufferView[], size: number) {
  const json = Buffer.from(JSON.stringify(doc))
  const padded = aligned(json.length)
  const out = Buffer.alloc(28 + padded + size)
  out.write('glTF')
  out.writeUInt32LE(2, 4)
  out.writeUInt32LE(out.length, 8)
  out.writeUInt32LE(padded, 12)
  out.write('JSON', 16)
  json.copy(out, 20)
  out.fill(32, 20 + json.length, 20 + padded)
  out.writeUInt32LE(size, 20 + padded)
  out.write('BIN\0', 24 + padded)
  let pos = 28 + padded
  for (const data of arrays) {
    out.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), pos)
    pos += aligned(data.byteLength)
  }
  return out
}

export async function glb(frame: Frame, options: ExportOptions = {}) {
  return (await encodeGlb(frame, options)).bytes
}

export async function encodeGlb(
  { scene, model }: Frame,
  {
    motion,
    replay,
    simulation,
    product,
    interchange,
    shot = product === undefined,
    aspect = 4 / 3,
  }: ExportOptions = {},
) {
  if (!motion && (replay || simulation)) throw Error('Animated capture requires motion settings')
  if (product && (shot || motion))
    throw Error('Product export uses a static source without shot or baked motion')
  const selection = product ? productSelection(model, product) : undefined
  const { applied: profile, handoff } = resolveInterchange(
    scene.interchange,
    interchange,
    !!motion,
    selection?.selected,
  )
  const children: number[] = []
  const nodes: GLTF.INode[] = [{ name: scene.name, ...modelBasis, children }]
  if (selection) nodes[0].scale = modelBasis.scale.map((v) => v * selection.report.scale)
  const accessors: GLTF.IAccessor[] = [],
    bufferViews: GLTF.IBufferView[] = [],
    meshes: GLTF.IMesh[] = [],
    materials: GLTF.IMaterial[] = []
  const doc: GLTF.IGLTF = {
    asset: { version: '2.0', generator: 'Agentic3D' },
    scene: 0,
    scenes: [{ name: scene.name, nodes: [0] }],
    nodes,
    accessors,
    bufferViews,
    meshes,
    materials,
  }
  const arrays: ArrayBufferView[] = []
  let size = 0
  // Different procedural meshes often have identical topology. Intern the
  // final encoded streams by attribute role and width. Keep animation tracks
  // separate because their interpretation and bounds depend on the channel.
  const streams = new Map<string, number>()
  function add(
    data: Float32Array | Uint16Array | Uint32Array,
    bounds?: { min: number[]; max: number[] },
    kind?: 'SCALAR' | 'VEC3' | 'VEC4',
  ) {
    const vertex = data instanceof Float32Array
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    const role = vertex ? (bounds ? 'position' : 'normal') : 'index' + data.BYTES_PER_ELEMENT
    const key = kind ? undefined : role + ':' + sha256(bytes)
    if (key) {
      const existing = streams.get(key)
      if (existing !== undefined) {
        const previous = arrays[accessors[existing].bufferView!]
        if (bytes.equals(Buffer.from(previous.buffer, previous.byteOffset, previous.byteLength)))
          return existing
      }
      streams.set(key, accessors.length)
    }
    const bufferView = arrays.length
    arrays.push(data)
    bufferViews.push({
      buffer: 0,
      byteOffset: size,
      byteLength: data.byteLength,
      target: kind ? undefined : vertex ? 34962 : 34963,
    })
    size += aligned(data.byteLength)
    return (
      accessors.push({
        bufferView,
        componentType: vertex ? 5126 : data instanceof Uint16Array ? 5123 : 5125,
        count: data.length / (kind === 'VEC4' ? 4 : kind === 'SCALAR' || !vertex ? 1 : 3),
        type: kind ?? (vertex ? 'VEC3' : 'SCALAR'),
        ...bounds,
      }) - 1
    )
  }
  function addPosition(positions: Float32Array) {
    const min = [Infinity, Infinity, Infinity],
      max = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < positions.length; i++) {
      const axis = i % 3,
        value = positions[i]
      if (value < min[axis]) min[axis] = value
      if (value > max[axis]) max[axis] = value
    }
    return add(positions, { min, max })
  }
  function geometry(key: string) {
    const g = selection?.reduced.get(key) ?? model.meshes[key]
    const positions = new Float32Array(g.positions)
    const attributes: Record<string, number> = { POSITION: addPosition(positions) }
    if (g.normals) attributes.NORMAL = add(new Float32Array(g.normals))
    const Index = positions.length / 3 <= 65535 ? Uint16Array : Uint32Array
    return { attributes, indices: add(new Index(g.indices)) }
  }
  const surfaceIDs = new Map<string, number>()
  function surface(name: string) {
    const cached = surfaceIDs.get(name)
    if (cached !== undefined) return cached
    const m = scene.materials[name]
    const mat: GLTF.IMaterial = {
      name,
      pbrMetallicRoughness: {
        baseColorFactor: [...new Color(m.color).toArray(), 1],
        metallicFactor: m.kind === 'metal' ? (profile?.metalFactor ?? 1) : 0,
        roughnessFactor: m.roughness,
      },
    }
    if (m.kind === 'glass') {
      doc.extensionsUsed ??= ['KHR_materials_transmission', 'KHR_materials_ior']
      mat.extensions = {
        KHR_materials_transmission: { transmissionFactor: 1 },
        KHR_materials_ior: { ior: m.ior ?? 1.5 },
      }
      if (m.attenuationDistance !== undefined) {
        if (!doc.extensionsUsed.includes('KHR_materials_volume'))
          doc.extensionsUsed.push('KHR_materials_volume')
        mat.pbrMetallicRoughness!.baseColorFactor = [1, 1, 1, 1]
        mat.extensions.KHR_materials_volume = {
          thicknessFactor: 1,
          attenuationColor: new Color(m.color).toArray(),
          attenuationDistance: m.attenuationDistance * nodes[0].scale![0],
        }
      }
    }
    const index = materials.push(mat) - 1
    surfaceIDs.set(name, index)
    return index
  }
  const shapes = new Map<string, ReturnType<typeof geometry>>()
  const variants = new Map<string, number>()
  for (const [name, obj] of Object.entries(model.objects)) {
    if (selection && !selection.selected.has(name)) continue
    const key = obj.mesh + '/' + obj.material
    let mesh = variants.get(key)
    if (mesh === undefined) {
      const shape = shapes.get(obj.mesh) ?? geometry(obj.mesh)
      shapes.set(obj.mesh, shape)
      mesh = meshes.push({ name: key, primitives: [{ ...shape, material: surface(obj.material) }] }) - 1
      variants.set(key, mesh)
    }
    children.push(
      nodes.push({
        name,
        mesh,
        matrix: obj.matrix.every((v, i) => v === identity[i]) ? undefined : obj.matrix,
      }) - 1,
    )
  }
  const shotNodes = shot ? addShot(doc, motion ? sampleScene(scene, 0) : scene, aspect) : undefined
  if (motion)
    await bakeMotion(doc, { scene, model }, motion, { replay, simulation }, shotNodes, add, addPosition)
  if (selection && product?.turntableSeconds !== undefined) {
    // Map the selected Z-up source center into scaled Y-up glTF metres.
    const [x, y] = selection.centerMm
    const unit = nodes[0].scale![0]
    const pivot = [x * unit, 0, -y * unit]
    nodes[0].translation = pivot.map((v) => -v)
    const parent = nodes.push({ name: 'Turntable', translation: pivot, children: [0] }) - 1
    doc.scenes![0].nodes = [parent]
    // Quarter turns keep each shortest-path quaternion arc unambiguous.
    const times = Float32Array.from([0, 1, 2, 3, 4], (i) => (i * product.turntableSeconds!) / 4)
    const h = Math.SQRT1_2
    const rotations = new Float32Array([0, 0, 0, 1, 0, h, 0, h, 0, 1, 0, 0, 0, h, 0, -h, 0, 0, 0, -1])
    doc.animations = [
      {
        name: 'Turntable',
        channels: [{ sampler: 0, target: { node: parent, path: 'rotation' } }],
        samplers: [
          {
            input: add(times, { min: [0], max: [times[4]] }, 'SCALAR'),
            output: add(rotations, undefined, 'VEC4'),
            interpolation: 'LINEAR',
          },
        ],
      },
    ]
  }
  if (profile?.clipName) {
    if (!doc.animations?.length) throw Error('clipName requires an animation')
    doc.animations[0].name = profile.clipName
  }
  if (profile?.namedMeshes?.length) {
    const instances = new Map<string, GLTF.INode>()
    const uses = new Map<number, number>()
    for (const node of nodes)
      if (node.mesh !== undefined) {
        instances.set(node.name!, node)
        uses.set(node.mesh, (uses.get(node.mesh) ?? 0) + 1)
      }
    for (const name of profile.namedMeshes) {
      const node = instances.get(name)
      if (node?.mesh === undefined) throw Error('Missing exported object: ' + name)
      const index = node.mesh,
        count = uses.get(index)!
      if (count > 1) {
        node.mesh = meshes.push({ ...meshes[index], name }) - 1
        uses.set(index, count - 1)
      } else meshes[index].name = name
    }
  }
  doc.buffers = [{ byteLength: size }]
  return { bytes: pack(doc, arrays, size), product: selection?.report, interchange: profile, handoff }
}
