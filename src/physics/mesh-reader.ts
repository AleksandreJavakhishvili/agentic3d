import { type Ray, Vector3, type Box3 } from 'three'
import type { PhysicsInput } from '../physics.js'
import type { Model, Geometry } from '../types.js'
import { terrainFaces, terrainRay } from './terrain.js'
import { split, triangleTree } from '../triangle-tree.js'

// Lazily index each distinct mesh once per world. The caller has already
// removed the collider's translation and rotation. Restore its local center
// offset, then undo scale for the ray and use inverse transpose for normals.
export function meshReader(
  model: Model,
  instances: PhysicsInput['instances'],
  indices: ReadonlyMap<string, number>,
) {
  const trees = new WeakMap<Geometry, ReturnType<typeof triangleTree>>()
  const mesh = (name: string) => model.meshes[model.objects[name].mesh]
  function index(name: string) {
    const geometry = mesh(name)
    let tree = trees.get(geometry)
    if (!tree) {
      tree = triangleTree(geometry)
      trees.set(geometry, tree)
    }
    return tree
  }
  function rayHit(name: string, ray: Ray, normal: Vector3, range: number) {
    const { center, scale, grid } = instances[indices.get(name)!]
    ray.origin.add(center).divide(scale)
    const units = ray.direction.divide(scale).length()
    ray.direction.divideScalar(units)
    const hit = grid ? terrainRay(mesh(name), grid, ray, range * units) : index(name).hit(ray)
    if (!hit) return
    normal.copy(hit.normal).divide(scale).normalize()
    return { index: hit.index, distance: hit.distance / units }
  }
  function surface(name: string) {
    const { scale, center } = instances[indices.get(name)!]
    return { scale, center }
  }
  function* faces(name: string, bounds?: Box3) {
    const { grid } = instances[indices.get(name)!]
    if (grid && bounds) {
      const midpoint = new Vector3()
      for (const face of terrainFaces(mesh(name), grid, bounds)) {
        yield { ...face, center: face.triangle.getMidpoint(midpoint) }
      }
      return
    }
    // Verification intentionally omits bounds so it sees every competing face.
    const pending = [index(name).root]
    while (pending.length) {
      const node = pending.pop()!
      if (bounds && !bounds.intersectsBox(node.bounds)) continue
      if (bounds && node.faces.length > 6) {
        const [a, b] = split(node)
        pending.push(b, a)
      } else yield* node.faces
    }
  }
  return { surface, faces, rayHit }
}
