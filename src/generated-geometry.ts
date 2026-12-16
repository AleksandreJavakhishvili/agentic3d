import { fixedBatch } from './physics/rigid-runtime.js'
import type { Model } from './types.js'

// Decode portable/geometry's geometry_v1 response. Copy out of the Wasm heap
// after the call because growing memory can invalidate the request view.
export function generatedGeometry(mode: number, params: number[], module?: WebAssembly.Module): Model {
  const batch = fixedBatch('geometry_v1', mode === 0 ? 360000 : mode === 1 ? 80000 : 16000, module)
  batch.packet.set([mode, ...params])
  const status = batch.run()
  if (status !== 0) throw Error('Geometry kernel failed (' + status + ')')
  const p = batch.packet
  let cursor = 7
  const take = (size: number) => Array.from(p.subarray(cursor, (cursor += size)))
  const names = mode === 0 ? ['shank', 'brilliant', 'claw'] : ['form']
  const model: Model = { meshes: {}, objects: {} }
  if (p[cursor++] !== names.length) throw Error('Unexpected geometry mesh count')
  for (const name of names) {
    const size = 3 * p[cursor++],
      count = p[cursor++]
    model.meshes[name] = { positions: take(size), normals: take(size), indices: take(count) }
  }
  const count = p[cursor++]
  for (let i = 0; i < count; i++) {
    const mesh = names[p[cursor++]]
    const name = String.fromCharCode(...take(p[cursor++]))
    model.objects[name] = {
      mesh,
      material: mesh === 'form' ? 'surface' : mesh === 'brilliant' ? 'stone' : 'metal',
      matrix: take(16),
    }
  }
  return model
}
