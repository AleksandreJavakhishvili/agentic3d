import { createHash } from 'node:crypto'
import { loadGlb } from '../tools/load-verified-glb.mjs'
import { Box3, Vector3 } from 'three'
export async function meshStreams(glb, { canonical = false } = {}) {
  const { scene, parser } = await loadGlb(glb, { geometryOnly: true })
  scene.updateMatrixWorld()
  const meshes = []
  scene.traverse((obj) => {
    if (!obj.isMesh) return
    const { position } = obj.geometry.attributes
    const count = obj.geometry.index?.count ?? position.count
    // Hash world-space triangle streams independently of node and material names.
    // Changes to vertex order can conservatively report a changed mesh.
    const digest = createHash('sha256')
    const triangles = []
    const face = []
    const vertex = new Vector3()
    const encoded = Buffer.alloc(24)
    for (let i = 0; i < count; i++) {
      vertex
        .fromBufferAttribute(position, obj.geometry.index?.getX(i) ?? i)
        .applyMatrix4(obj.matrixWorld)
      for (let axis = 0; axis < 3; axis++)
        encoded.writeDoubleLE(vertex.getComponent(axis) || 0, 8 * axis)
      if (!canonical) digest.update(encoded)
      else {
        face.push(encoded.toString('hex'))
        if (face.length === 3) {
          // Collapse cyclic rotations, retaining winding and duplicate faces.
          const [a, b, c] = face
          triangles.push([a + b + c, b + c + a, c + a + b].sort()[0])
          face.length = 0
        }
      }
    }
    if (canonical) for (const triangle of triangles.sort()) digest.update(triangle)
    const signature = digest.digest('hex')
    const box = new Box3().setFromObject(obj)

    const { meshes: mesh, primitives: primitive } = parser.associations.get(obj)
    const index = parser.json.meshes[mesh].primitives[primitive].material
    const pbr = parser.json.materials?.[index]?.pbrMetallicRoughness ?? {}
    meshes.push({
      signature,
      box,
      count,
      name: obj.name,
      color: pbr.baseColorFactor ?? [1, 1, 1, 1],
      metal: pbr.metallicFactor ?? 1,
      roughness: pbr.roughnessFactor ?? 1,
    })
  })
  return meshes
}
