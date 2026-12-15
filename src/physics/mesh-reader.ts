import type { Ray, Vector3 } from 'three'
import type { PhysicsInput } from '../physics.js'
import type { Model, Geometry } from '../types.js'
import { triangleTree } from '../triangle-tree.js'

// Lazily index each distinct mesh once per world. The caller has already
// removed the collider's translation and rotation. Restore its local center
// offset, then undo scale for the ray and use inverse transpose for normals.
export function meshReader(
  model: Model,
  instances: PhysicsInput['instances'],
  indices: ReadonlyMap<string, number>,
) {
  const trees = new WeakMap<Geometry, ReturnType<typeof triangleTree>>()
  function index(name: string) {
    const geometry = model.meshes[model.objects[name].mesh]
    let tree = trees.get(geometry)
    if (!tree) {
      tree = triangleTree(geometry)
      trees.set(geometry, tree)
    }
    return tree
  }
  function rayHit(name: string, ray: Ray, normal: Vector3) {
    const { center, scale } = instances[indices.get(name)!]
    const tree = index(name)
    ray.origin.add(center).divide(scale)
    const units = ray.direction.divide(scale).length()
    ray.direction.divideScalar(units)
    const hit = tree.hit(ray)
    if (!hit) return
    normal.copy(hit.normal).divide(scale).normalize()
    return { index: hit.index, distance: hit.distance / units }
  }
  function surface(name: string) {
    const { scale, center } = instances[indices.get(name)!]
    return { root: index(name).root, scale, center }
  }
  return { surface, rayHit }
}
