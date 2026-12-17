import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import validator from 'gltf-validator'
import { MeshStandardMaterial } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

export async function loadGlb(asset, { geometryOnly = false } = {}) {
  const bytes = readFileSync(asset)
  const { issues } = await validator.validateBytes(bytes)
  assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages.slice(0, 3)))
  const loader = new GLTFLoader()
  // Validate the original GLB, but skip browser image decoding for geometry audits.
  if (geometryOnly)
    loader.register(() => ({
      name: 'geometryAudit',
      loadMaterial: async () => new MeshStandardMaterial(),
    }))
  return loader.parseAsync(Uint8Array.from(bytes).buffer, '')
}
