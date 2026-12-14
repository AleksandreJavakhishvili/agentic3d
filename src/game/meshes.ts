import * as T from 'three'
import type { Frame } from '../types.js'
export function buildMeshes(
  world: T.Scene,
  { scene, model }: Frame,
  floor?: string,
  pickups: string[] = [],
) {
  const geometry = new Map<string, T.BufferGeometry>()
  for (const [id, g] of Object.entries(model.meshes)) {
    const buffer = new T.BufferGeometry()
    buffer.setAttribute('position', new T.Float32BufferAttribute(g.positions, 3))
    buffer.setIndex(g.indices)
    if (g.normals) buffer.setAttribute('normal', new T.Float32BufferAttribute(g.normals, 3))
    else buffer.computeVertexNormals()
    geometry.set(id, buffer)
  }
  const meshes = new Map<string, T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>>()
  for (const [id, obj] of Object.entries(model.objects)) {
    const material = scene.materials[obj.material]
    const mesh = new T.Mesh(
      geometry.get(obj.mesh),
      new T.MeshStandardMaterial({
        color: material.color,
        roughness: material.roughness,
        metalness: material.kind === 'metal' ? 0.35 : 0,
        emissive: pickups.includes(id) ? material.color : 0,
        emissiveIntensity: 0.45,
      }),
    )
    mesh.applyMatrix4(new T.Matrix4().fromArray(obj.matrix))
    mesh.castShadow = id !== floor
    mesh.receiveShadow = true
    meshes.set(id, mesh)
    world.add(mesh)
  }
  return meshes
}
