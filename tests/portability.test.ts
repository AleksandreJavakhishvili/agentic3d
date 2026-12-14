import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NodeIO, getBounds } from '@gltf-transform/core'
import { KHRMaterialsIOR, KHRMaterialsTransmission, KHRLightsPunctual } from '@gltf-transform/extensions'
import { glb } from '../src/export.js'
import { evaluate, patch } from '../src/scene.js'
import lamp from '../examples/assembly.json' with { type: 'json' }
import ring from '../examples/allegra.json' with { type: 'json' }
const io = new NodeIO().registerExtensions([
  KHRMaterialsIOR,
  KHRMaterialsTransmission,
  KHRLightsPunctual,
])
test('assembly reuses geometry and accepts part transforms and removal', async () => {
  const { scene, model } = evaluate(lamp)
  assert.equal(Object.keys(model.meshes).length, 3)
  const moved = evaluate(patch(scene, { parts: { shade: null, globe: { position: [1, 2, 3] } } }))
  assert.equal(moved.model.objects.shade, undefined)
  assert.deepEqual(moved.model.objects.globe.matrix.slice(12, 15), [1, 2, 3])
  assert.throws(
    () => evaluate(patch(scene, { parts: { globe: { material: 'missing' } } })),
    /Missing material/,
  )
  const out = await io.readBinary(await glb({ scene, model }))
  assert.equal(out.getRoot().listMeshes().length, 4)
})
test('GLB preserves instances, units, vertical axis and glass', async () => {
  const doc = await io.readBinary(await glb(evaluate(ring)))
  const root = doc.getRoot()
  assert.equal(root.listNodes().filter((n) => n.getMesh()).length, 180)
  assert.equal(root.listMeshes().length, 3)
  const { min, max } = getBounds(root.listScenes()[0])
  assert.ok(max[0] - min[0] > 0.02 && max[0] - min[0] < 0.022)
  assert.ok(max[1] - min[1] > 0.0024 && max[1] - min[1] < 0.0035)
  assert.equal(
    root
      .listMaterials()
      .find((m) => m.getName() === 'stone')
      ?.getExtension('KHR_materials_ior')?.extensionName,
    'KHR_materials_ior',
  )
})
