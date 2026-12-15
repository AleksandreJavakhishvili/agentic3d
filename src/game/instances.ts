import * as T from 'three'
import type { Frame } from '../types.js'

type Mesh = T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>

// Three's instanced normal transform assumes perpendicular basis vectors.
// A reflected transform also needs its own face winding.
function supported(matrix: T.Matrix4) {
  if (!(matrix.determinant() > 0)) return false
  const e = matrix.elements
  for (let i = 0; i < 8; i += 4) {
    for (let j = i + 4; j <= 8; j += 4) {
      const dot = e[i] * e[j] + e[i + 1] * e[j + 1] + e[i + 2] * e[j + 2]
      if (
        Math.abs(dot) >
        1e-7 * Math.hypot(e[i], e[i + 1], e[i + 2]) * Math.hypot(e[j], e[j + 1], e[j + 2])
      )
        return false
    }
  }
  return true
}

// Retain each logical mesh for simulation, posing and the observer ID pass.
// Only direct scene children with fixed material and geometry are eligible.
export function instanceGroups(
  world: T.Scene,
  model: Frame['model'],
  meshes: Map<string, Mesh>,
  excluded: Set<string>,
) {
  const groups = new Map<string, Mesh[]>()
  for (const [name, mesh] of meshes) {
    if (excluded.has(name) || mesh.parent !== world) continue
    const key = JSON.stringify([mesh.geometry.id, model.objects[name].material, mesh.castShadow])
    const group = groups.get(key) ?? []
    group.push(mesh)
    groups.set(key, group)
  }
  const batches: { batch: T.InstancedMesh; members: Mesh[] }[] = []
  for (const members of groups.values()) {
    if (members.length < 3) continue
    const first = members[0]
    const batch = new T.InstancedMesh(first.geometry, first.material, members.length)
    batch.castShadow = first.castShadow
    batch.receiveShadow = first.receiveShadow
    world.remove(...members)
    world.add(batch)
    batches.push({ batch, members })
  }
  function sync() {
    for (const { batch, members } of batches) {
      let count = 0
      for (const mesh of members) {
        if (mesh.matrixAutoUpdate) mesh.updateMatrix()
        if (mesh.visible && !supported(mesh.matrix)) {
          if (!mesh.parent) world.add(mesh)
          continue
        }
        if (mesh.parent === world) world.remove(mesh)
        if (mesh.visible) batch.setMatrixAt(count++, mesh.matrix)
      }
      batch.count = count
      batch.visible = count > 0
      batch.instanceMatrix.needsUpdate = true
      if (count) batch.computeBoundingSphere()
    }
  }
  sync()
  return sync
}
