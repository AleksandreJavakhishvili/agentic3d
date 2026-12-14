import { Box3, Matrix4, Vector3 } from 'three'
import type { Frame, Geometry, Model } from './types.js'

export function worldMesh(model: Model, name: string) {
  const object = model.objects[name]
  if (!Object.hasOwn(model.objects, name)) throw Error('Unknown object ' + name)
  const matrix = new Matrix4().fromArray(object.matrix)
  const { positions, indices } = model.meshes[object.mesh]
  const points: Vector3[] = []
  for (let i = 0; i < positions.length; i += 3)
    points.push(new Vector3().fromArray(positions, i).applyMatrix4(matrix))
  return { points, indices }
}

export function shiftedPosition({ scene, model }: Frame, name: string, delta: Vector3) {
  const part = scene.parts?.[name]
  if (!part) throw Error('The moving object must be an authored part')
  if (part.parent) {
    // Child placements inherit rotation but never their parent's dimensions.
    const rotation = new Matrix4().extractRotation(
      new Matrix4().fromArray(model.objects[part.parent].matrix),
    )
    delta.applyMatrix4(rotation.transpose())
  }
  return delta.add(new Vector3(...part.position)).toArray()
}

// Per operation. Animated geometry can change while keeping the same mesh ID.
export function boundsReader() {
  const boxes = new WeakMap<Geometry, Box3>()
  return (mesh: Geometry) => {
    let box = boxes.get(mesh)
    if (!box) {
      box = new Box3().setFromArray(mesh.positions)
      boxes.set(mesh, box)
    }
    return box
  }
}
