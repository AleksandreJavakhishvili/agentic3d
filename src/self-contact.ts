import { fixedBatch } from './physics/rigid-runtime.js'
import type { Geometry } from './types.js'

// Mesh topology is constant across samples. Rigid motion and invertible
// scaling preserve self-intersections, so no world transform is needed.
export function selfContactSampler(
  { positions, indices }: Pick<Geometry, 'positions' | 'indices'>,
  module?: WebAssembly.Module,
) {
  const count = positions.length
  const batch = fixedBatch('self_contact_v1', 6 + count + indices.length, module)
  batch.packet.set([count, indices.length], 4)
  batch.packet.set(indices, 6 + count)
  return (points: ArrayLike<number> = positions) => {
    if (points.length !== count) throw Error('Self-contact requires the original vertex count')
    batch.packet.set(points, 6)
    const status = batch.run()
    if (status === -2)
      throw Error('Self-contact exceeded 20 million candidate pairs. Simplify the mesh.')
    if (status !== 0) throw Error('Invalid self-contact mesh')
    const [pairs, a, b, collapsed] = batch.packet
    return { pairs, faces: pairs ? ([a, b] as [number, number]) : null, collapsed }
  }
}
