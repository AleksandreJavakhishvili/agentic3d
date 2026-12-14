import { Matrix4, Vector3 } from 'three'
import type { Geometry } from './types.js'

// Work in the contact box's orthonormal basis. Fibers already use local mm.
// Select the least compression that puts the entire strand on one side
// of a face. The convex hull then excludes the interior, even for thin boxes.
export function compressFibers(asset: Geometry, layer: number[], box: number[]) {
  const matrix = new Matrix4().fromArray(box)
  const half = new Vector3().setFromMatrixScale(matrix).multiplyScalar(0.5)
  const relative = new Matrix4()
    .extractRotation(matrix)
    .copyPosition(matrix)
    .invert()
    .multiply(new Matrix4().fromArray(layer))
  const inverse = relative.clone().invert()
  const vertices = Array.from({ length: 7 }, () => new Vector3())
  const base = new Vector3(),
    normal = new Vector3(),
    edge = new Vector3()
  const positions = asset.positions.slice()
  for (let start = 0; start < positions.length; start += 21) {
    for (const [j, p] of vertices.entries()) p.fromArray(positions, start + 3 * j).applyMatrix4(relative)
    // The base ring sits slightly below the surface. Its center stays
    // fixed, so touching solids still leave a positive thickness.
    base.copy(vertices[0]).add(vertices[1]).add(vertices[2]).divideScalar(3)
    // Allow shallow solver penetration by bedding the strand farther
    // into its source. Limit the displacement by the actual strand height.
    normal
      .subVectors(vertices[1], vertices[0])
      .cross(edge.subVectors(vertices[2], vertices[0]))
      .normalize()
    const height = Math.abs(edge.subVectors(vertices[6], base).dot(normal))
    let shift = 0
    let scale = 0,
      axis = 0
    for (let k = 0; k < 3; k++) {
      const origin = base.getComponent(k)
      const gap = Math.abs(origin) - half.getComponent(k)
      let reach = 0
      for (const p of vertices) reach = Math.max(reach, Math.sign(origin) * (origin - p.getComponent(k)))
      if (reach <= gap) {
        scale = 1
        break
      }
      if (!reach) continue
      const facing = Math.max(0, -normal.getComponent(k) * Math.sign(origin))
      const inset = Math.max(0, Math.min(reach, height) * 0.01 - gap)
      const depth = Math.min(inset, height * 0.1 * facing)
      if ((gap + depth) / reach > scale) {
        scale = (gap + depth) / reach
        shift = depth * Math.sign(origin)
        axis = k
      }
    }
    if (scale === 1) continue
    if (scale < 1e-5) throw Error('Fiber base inside contact box or too close to compress')
    const center = base.getComponent(axis)
    for (const [j, p] of vertices.entries()) {
      p.setComponent(axis, center + shift + (p.getComponent(axis) - center) * scale)
      p.applyMatrix4(inverse).toArray(positions, start + 3 * j)
    }
  }
  return { positions, indices: asset.indices }
}
