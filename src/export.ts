import { Document, NodeIO, type Mesh, type mat4 } from '@gltf-transform/core'
import { KHRMaterialsTransmission, KHRMaterialsIOR } from '@gltf-transform/extensions'
import { Color } from 'three'
import { mkdir, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { local } from './store.js'
import type { Frame } from './types.js'
export async function glb({ scene, model }: Frame) {
  const doc = new Document(),
    buffer = doc.createBuffer()
  const root = doc
    .createNode(scene.name)
    .setScale([0.001, 0.001, 0.001])
    .setRotation([-Math.SQRT1_2, 0, 0, Math.SQRT1_2])
  doc.createScene(scene.name).addChild(root)
  const materials = new Map(
    Object.entries(scene.materials).map(([name, spec]) => {
      const { r, g, b } = new Color(spec.color)
      const m = doc
        .createMaterial(name)
        .setBaseColorFactor([r, g, b, 1])
        .setMetallicFactor(spec.kind === 'metal' ? 1 : 0)
        .setRoughnessFactor(spec.roughness)
      if (spec.kind === 'glass') {
        m.setExtension(
          'KHR_materials_transmission',
          doc.createExtension(KHRMaterialsTransmission).createTransmission().setTransmissionFactor(1),
        )
        m.setExtension(
          'KHR_materials_ior',
          doc
            .createExtension(KHRMaterialsIOR)
            .createIOR()
            .setIOR(spec.ior ?? 2.417),
        )
      }
      return [name, m]
    }),
  )
  const meshes = new Map<string, Mesh>()
  for (const [name, obj] of Object.entries(model.objects)) {
    const key = obj.mesh + '/' + obj.material
    let mesh = meshes.get(key)
    if (!mesh) {
      const g = model.meshes[obj.mesh]
      const attribute = (a: number[]) =>
        doc.createAccessor().setBuffer(buffer).setType('VEC3').setArray(new Float32Array(a))
      const indices = doc
        .createAccessor()
        .setBuffer(buffer)
        .setType('SCALAR')
        .setArray(new Uint32Array(g.indices))
      const primitive = doc
        .createPrimitive()
        .setAttribute('POSITION', attribute(g.positions))
        .setIndices(indices)
        .setMaterial(materials.get(obj.material)!)
      if (g.normals) primitive.setAttribute('NORMAL', attribute(g.normals))
      mesh = doc.createMesh(key).addPrimitive(primitive)
      meshes.set(key, mesh)
    }
    root.addChild(
      doc
        .createNode(name)
        .setMesh(mesh)
        .setMatrix(obj.matrix as mat4),
    )
  }
  return new NodeIO().registerExtensions([KHRMaterialsTransmission, KHRMaterialsIOR]).writeBinary(doc)
}
export async function exportProject(frame: Frame, revision: number) {
  const folder = join(local, 'exports', 'r' + revision + '-' + randomUUID())
  await mkdir(folder, { recursive: true })
  const asset = join(folder, 'model.glb'),
    project = join(folder, 'scene.json')
  await writeFile(asset, await glb(frame))
  await writeFile(project, JSON.stringify(frame.scene, null, 2))
  return { revision, asset, project }
}
