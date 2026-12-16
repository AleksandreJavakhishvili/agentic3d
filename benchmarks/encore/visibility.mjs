// Check the identical scored deliveries with two shared camera candidates.
import { readFileSync, writeFileSync } from 'node:fs'
import { auditGlbVisibility } from '../../src/sdk.ts'
import { rigidWasmFile } from '../../src/portable/files.ts'
import assert from 'node:assert/strict'
const file = (name) => new URL(name, import.meta.url)
const options = {
  subjects: ['baton'],
  cameras: [480, -720].map((x) => ({ eye: [x, -1100, 420], target: [0, 0, 107], span: 340 })),
  minPixels: 50,
  minFraction: 0.5,
  width: 320,
  height: 320,
  hz: 24,
}
const scores = JSON.parse(readFileSync(file('scores.json')))
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const results = {}
for (const name of ['agentic3d', 'agentic3d-edit', 'blender', 'blender-edit']) {
  const bytes = readFileSync(file(name + '/result.glb'))
  results[name] = await auditGlbVisibility(bytes, options)
  assert.deepEqual(await auditGlbVisibility(bytes, options, wasm), results[name])
  assert.equal(results[name].sha256, scores[name].sha256)
}
writeFileSync(file('visibility.json'), JSON.stringify({ options, results }, null, 2) + '\n')
