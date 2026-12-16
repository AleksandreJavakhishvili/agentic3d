import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { evaluate } from '../src/sdk.js'
import { playbackFootprint, measureSupport } from '../src/support.js'
import { rigidWasmFile } from '../src/portable/files.js'
import example from '../examples/mesh.json' with { type: 'json' }

const args = { objects: ['base'], planeZ: 0, tolerance: 0.001 }
const { model } = evaluate({
  ...example,
  parts: { base: { shape: 'box', dimensions: [2, 2, 2], material: 'clay', position: [0, 0, 1] } },
})
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
for (const module of [undefined, wasm]) {
  test(
    'playback footprint follows load, transform and mesh changes on ' + (module ? 'WASM' : 'native'),
    () => {
      const base = model.objects.base
      const moved = { ...base, matrix: [...base.matrix] }
      moved.matrix[12] += 3
      const lifted = { ...moved, matrix: [...moved.matrix] }
      lifted.matrix[14] += 1
      const morph = structuredClone(model.meshes)
      const vertices = morph[base.mesh].positions
      for (let i = 0; i < vertices.length; i += 3) vertices[i] *= 2
      for (const limit of [3, 256]) {
        const read = playbackFootprint(args, limit, module)
        for (const [instance, meshes] of [
          [base, model.meshes],
          [moved, model.meshes],
          [moved, morph],
          [lifted, morph],
          [base, model.meshes],
        ] as const) {
          const frame = { model: { meshes, objects: { base: instance } } }
          for (const loadXY of [[0, 0], [2, 1], undefined, [0, -3], [0, 0]] as (
            [number, number] | undefined
          )[]) {
            const fresh = measureSupport(frame, { ...args, loadXY }, limit, module)
            const actual = read(frame, loadXY)
            assert.deepEqual(actual, fresh)
          }
        }
      }
    },
  )
}
