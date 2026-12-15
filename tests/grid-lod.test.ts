import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NodeIO } from '@gltf-transform/core'
import { compose, evaluate, glb } from '../src/sdk.js'
import { productSelection } from '../src/product.js'
import { rigidWasmFile } from '../src/portable/files.js'
import { Matrix4, Vector3 } from 'three'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const { scene, add, tube, mat, light } = compose('Closed grid')
const finish = mat('trim', '#fedcba')
const ref = add('box', finish, [0, 0, 0], [2, 2, 20])
const path = Array.from({ length: 32 }, (_, i): [number, number, number] => [
  5 * Math.cos((i * Math.PI) / 16),
  5 * Math.sin((i * Math.PI) / 16),
  0,
])
const loop = tube(finish, [...path, path[0]], 1)
light([0, 0, 40], 4, 500)
const frame = evaluate(scene([0, -40, 10], [0, 0, 0], 30))
const { model } = frame
const key = model.objects[loop].mesh
const source = model.meshes[key]
test('closed grid reduction bounds all fine vertices in output units including both seams', async () => {
  const options = { heightMm: 40, maxDeviationMm: 0.3 }
  const result = productSelection(model, options)
  assert.deepEqual(result, productSelection(model, options, wasm))
  const mesh = result.reduced.get(key)!
  assert.equal(mesh.indices.length, source.indices.length / 4)
  const m = new Matrix4().fromArray(model.objects[loop].matrix)
  const vertex = (a: number[], i: number) =>
    new Vector3(Math.fround(a[i * 3]), Math.fround(a[i * 3 + 1]), Math.fround(a[i * 3 + 2]))
      .applyMatrix4(m)
      .multiplyScalar(2)
  let worst = 0
  for (let i = 0; i < 1024; i++) {
    const x = i % 32,
      y = Math.floor(i / 32)
    const a = Math.floor(y / 2) * 16 + Math.floor(x / 2)
    const b = (Math.ceil(y / 2) % 16) * 16 + (Math.ceil(x / 2) % 16)
    const sample = vertex(mesh.positions, a).lerp(vertex(mesh.positions, b), 0.5)
    worst = Math.max(worst, sample.distanceTo(vertex(source.positions, i)))
  }
  assert.ok(worst > 0 && worst <= options.maxDeviationMm)
  assert.ok(Math.abs(result.report.detail!.worstDeviationMm - worst) < 1e-10)
  const bytes = await glb(frame, { product: options })
  const root = (await new NodeIO().readBinary(bytes)).getRoot()
  assert.equal(
    root
      .listNodes()
      .find((n) => n.getName() === loop)!
      .getMesh()!
      .listPrimitives()[0]
      .getIndices()!
      .getCount(),
    mesh.indices.length,
  )
  assert.equal(source.positions.length, 3072)
  assert.equal(productSelection(model, { ...options, heightMm: 400 }).reduced.size, 0)
  assert.deepEqual(
    await glb(frame, { product: {} }),
    await glb(frame, { product: { maxDeviationMm: 1e-6 } }),
  )
})

test('global extrema, all shared placements and exact grid topology constrain detail', () => {
  const options = { maxDeviationMm: 0.15 }
  assert.equal(productSelection(model, { ...options, exclude: [ref] }).reduced.size, 0)
  const copy = structuredClone(model)
  const obj = copy.objects[loop]
  copy.objects.large = {
    ...obj,
    matrix: new Matrix4().makeScale(10, 10, 1).multiply(new Matrix4().fromArray(obj.matrix)).toArray(),
  }
  assert.equal(productSelection(copy, options).reduced.size, 0)
  assert.equal(productSelection(copy, { ...options, exclude: ['large'] }).reduced.size, 1)
  copy.meshes[key].indices.reverse()
  assert.equal(productSelection(copy, { ...options, exclude: ['large'] }).reduced.size, 0)
  assert.throws(() => productSelection(copy, { maxDeviationMm: 0 }))
})
