// Measure the full audit including decode, matrix sampling, rasterization and scoring.
import { readFileSync } from 'node:fs'
import { auditGlbVisibility } from '../../src/sdk.ts'
import { rigidWasmFile } from '../../src/portable/files.ts'
import assert from 'node:assert/strict'
import { file } from './study.mjs'
const { options, results } = JSON.parse(readFileSync(file('visibility.json')))
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
for (const name of ['agentic3d-edit', 'blender-edit']) {
  const bytes = readFileSync(file(name + '/result.glb'))
  for (const module of [undefined, wasm]) {
    const times = []
    for (let i = 0; i < 4; i++) {
      const start = performance.now()
      const result = await auditGlbVisibility(bytes, options, module)
      const ms = performance.now() - start
      assert.deepEqual(result, results[name])
      if (i) times.push(Math.round(ms))
    }
    console.log(name, module ? 'wasm' : 'native', times)
  }
}
