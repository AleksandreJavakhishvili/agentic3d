import { Box3, Matrix4, Vector3 } from 'three'
import type { Model } from './types.js'
export function inventory(model: Model, offset: number, limit: number, material?: string) {
  const point = new Vector3(),
    matrix = new Matrix4()
  const entries = Object.entries(model.objects).filter(
    ([, obj]) => material === undefined || obj.material === material,
  )
  const objects = entries.slice(offset, offset + limit).map(([name, obj]) => {
    const bounds = new Box3()
    const { positions, indices } = model.meshes[obj.mesh]
    matrix.fromArray(obj.matrix)
    for (let i = 0; i < positions.length; i += 3)
      bounds.expandByPoint(point.fromArray(positions, i).applyMatrix4(matrix))
    return {
      name,
      ...obj,
      triangles: indices.length / 3,
      bounds: { min: bounds.min.toArray(), max: bounds.max.toArray() },
    }
  })
  return { total: entries.length, objects }
}

export { auditMesh } from './mesh.js'
