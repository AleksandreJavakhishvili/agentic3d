import { Document, NodeIO, type Mesh, type mat4 } from '@gltf-transform/core'
import { KHRMaterialsTransmission, KHRMaterialsIOR } from '@gltf-transform/extensions'
import { Color } from 'three'
import { writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import pkg from '../package.json' with { type: 'json' }
import { join } from 'node:path'
import { exportDirectory } from './workspace.js'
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
  const folder = await exportDirectory(revision)
  const asset = join(folder, 'model.glb'),
    project = join(folder, 'scene.json'),
    manifest = join(folder, 'manifest.json')
  const source = JSON.stringify(frame.scene, null, 2)
  const binary = await glb(frame)
  const hash = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex')
  const inventory = {
    version: 1,
    engine: pkg.version,
    revision,
    generator: frame.scene.generator,
    sha256: { 'scene.json': hash(source), 'model.glb': hash(binary) },
    meshes: Object.fromEntries(
      Object.entries(frame.model.meshes).map(([key, g]) => [key, hash(JSON.stringify(g))]),
    ),
  }
  await Promise.all([
    writeFile(asset, binary),
    writeFile(project, source),
    writeFile(manifest, JSON.stringify(inventory, null, 2)),
  ])
  return { revision, asset, project, manifest }
}
