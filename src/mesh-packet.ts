// Indexed mesh records are shared by every instance in this call. Matrices
// map normalized local positions to world mm or the metering camera frame.
import { Matrix4 } from 'three'
import { fixedBatch } from './physics/rigid-runtime.js'
import type { Model } from './types.js'

// Decoded GLB accessors can stay in typed arrays until the packet copy.
export type IndexedModel = {
  objects: Model['objects']
  meshes: Record<string, { positions: ArrayLike<number>; indices: ArrayLike<number> }>
}

export function meshPacket(
  model: IndexedModel,
  names: string[],
  options: {
    kernel:
      | 'surface_gap_v1'
      | 'mesh_drift_v1'
      | 'grid_lod_v1'
      | 'mesh_extents_v1'
      | 'support_v1'
      | 'visibility_v1'
    prefix?: number[]
    suffix?: ArrayLike<number>
    minSize?: number
    view?: Matrix4
    extraViews?: { objects: IndexedModel['objects']; view: Matrix4; scale: number }[]
    selected?: Set<string>
    module?: WebAssembly.Module
  },
) {
  const { prefix = [], suffix = [], minSize = 0, view, selected } = options
  const meshIds = new Map<string, number>()
  const header = prefix.length + 2 + suffix.length
  const extra = options.extraViews ?? []
  let size = header + 18 * names.length + extra.length * (1 + 18 * names.length)
  for (const name of names) {
    const { mesh } = model.objects[name]
    if (meshIds.has(mesh)) continue
    meshIds.set(mesh, meshIds.size)
    const { positions, indices } = model.meshes[mesh]
    size += 2 + positions.length + indices.length
  }
  const batch = fixedBatch(options.kernel, Math.max(size, minSize), options.module)
  const input = batch.packet
  input.set([...prefix, meshIds.size, names.length])
  input.set(suffix, prefix.length + 2)
  let offset = header
  for (const mesh of meshIds.keys()) {
    const { positions, indices } = model.meshes[mesh]
    input.set([positions.length, indices.length], offset)
    input.set(positions, offset + 2)
    input.set(indices, offset + 2 + positions.length)
    offset += 2 + positions.length + indices.length
  }
  const matrix = new Matrix4()
  function instances(objects: IndexedModel['objects'], view?: Matrix4) {
    for (const name of names) {
      const instance = objects[name]
      if (instance.mesh !== model.objects[name].mesh) throw Error('View mesh changed: ' + name)
      input[offset] = meshIds.get(instance.mesh)!
      input[offset + 1] = Number(!selected || selected.has(name))
      input.set(
        view ? matrix.fromArray(instance.matrix).premultiply(view).elements : instance.matrix,
        offset + 2,
      )
      offset += 18
    }
  }
  instances(model.objects, view)
  for (const next of extra) {
    input[offset++] = next.scale
    instances(next.objects, next.view)
  }
  return batch
}

// All named objects must share one mesh. Test the same candidate against
// every placement so a shared asset never exceeds its delivery tolerance.
export function reduceGrid(
  model: Model,
  names: string[],
  maxDeviation: number,
  scale = 1,
  module?: WebAssembly.Module,
) {
  const { positions, normals, indices } = model.meshes[model.objects[names[0]].mesh]
  if (!normals || indices.length > 2 * positions.length || positions.length < 54) return
  const task = meshPacket(model, names, {
    kernel: 'grid_lod_v1',
    module,
    prefix: [maxDeviation, scale, normals.length],
    suffix: normals,
  })
  if (task.run() !== 0) throw Error('Invalid mesh grid ' + names[0])
  const out = task.packet,
    n = out[0]
  if (!n) return
  // Each removed interior vertex eliminates two triangles.
  const count = indices.length - 6 * (positions.length / 3 - n)
  const read = (start: number, end: number) => Array.from(out.subarray(2 + start, 2 + end))
  return {
    error: out[1],
    geometry: {
      positions: read(0, 3 * n),
      normals: read(3 * n, 6 * n),
      indices: read(6 * n, 6 * n + count),
    },
  }
}

export function captureVertices(model: IndexedModel, names: string[], module?: WebAssembly.Module) {
  const size = names.reduce((n, id) => n + 1 + model.meshes[model.objects[id].mesh].positions.length, 0)
  const task = meshPacket(model, names, { kernel: 'mesh_drift_v1', prefix: [0], minSize: size, module })
  if (task.run()) throw Error('Invalid vertex capture')
  return task.packet.slice(0, size)
}
export function vertexDrift(
  model: IndexedModel,
  names: string[],
  reference: Float64Array,
  module?: WebAssembly.Module,
) {
  if (!reference.length) throw Error('Empty vertex reference')
  const task = meshPacket(model, names, {
    kernel: 'mesh_drift_v1',
    prefix: [reference.length],
    suffix: reference,
    module,
  })
  if (task.run()) throw Error('Mismatched vertex samples')
  return task.packet[0]
}
