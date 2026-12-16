import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { generatedGeometry } from '../src/generated-geometry.js'
import { rigidWasmFile } from '../src/portable/files.js'

test('Rust and WebAssembly agree on generator meshes and placements', () => {
  const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
  const cases = [
    [0, 14, 2.4, 0.53, 28, 38, 0.22],
    [0, 22, 2.65, 0.61, 40, 44, 0.26],
    [1, 7, 2.5],
    ...Array.from({ length: 6 }, (_, i) => [i + 2, 0.57, 34.5, 40.75]),
  ]
  for (const [mode, ...parameters] of cases) {
    const native = generatedGeometry(mode, parameters)
    const web = generatedGeometry(mode, parameters, wasm)
    assert.deepEqual(web.meshes, native.meshes)
    assert.deepEqual(web.objects, native.objects)
  }
  assert.throws(() => generatedGeometry(1, [3, 4], wasm))
})
