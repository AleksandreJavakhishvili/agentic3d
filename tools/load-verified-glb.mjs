import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import validator from 'gltf-validator'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

export async function loadGlb(asset) {
  const bytes = readFileSync(asset)
  const { issues } = await validator.validateBytes(bytes)
  assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages.slice(0, 3)))
  return new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
}
