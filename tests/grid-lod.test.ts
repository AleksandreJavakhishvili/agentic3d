import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NodeIO } from '@gltf-transform/core'
import { compose, evaluate, glb } from '../src/sdk.js'
import { verifyProduct } from '../src/product-audit.js'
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
  const audit = await verifyProduct(bytes, model, result.report)
  assert.equal(audit.triangles, result.report.detail!.triangles)
  assert.ok(Math.abs(audit.heightMm - 40) < 1e-6)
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

test('open tubes retain both cap fans and every latitude of rounded ends', async () => {
  const c = compose('Caps')
  const material = c.mat('wire', '#674432')
  c.add('box', material, [0, 0, 0], [1, 1, 20])
  const straight = Array.from({ length: 49 }, (_, i): [number, number, number] => [i, 0, 0])
  const tubes = [
    c.tube(material, straight, 0.5, ['flat', 'flat']),
    c.tube(material, straight, 0.5, ['round', 'round']),
  ]
  c.light([0, 0, 10], 5, 200)
  const f = evaluate(c.scene([0, -10, 5], [0, 0, 0], 50))
  const options = { maxDeviationMm: 0.001 }
  const result = productSelection(f.model, options)
  assert.deepEqual(result, productSelection(f.model, options, wasm))
  for (const id of tubes) {
    const mesh = f.model.objects[id].mesh
    const initial = f.model.meshes[mesh]
    const reduced = result.reduced.get(mesh)!
    assert.ok(reduced.indices.length < initial.indices.length)
    // A 32-sided round end has seven latitude rings, the equator and one pole.
    const components = 3 * (8 * 32 + 1)
    for (const attribute of ['positions', 'normals'] as const) {
      assert.deepEqual(
        reduced[attribute]!.slice(0, components),
        initial[attribute]!.slice(0, components),
      )
      assert.deepEqual(reduced[attribute]!.slice(-components), initial[attribute]!.slice(-components))
    }
    const edges = new Set<string>()
    const indices = reduced.indices
    for (let i = 0; i < indices.length; i++) {
      const from = indices[i],
        to = indices[i % 3 === 2 ? i - 2 : i + 1]
      assert.ok(from >= 0 && from < reduced.positions.length / 3)
      assert.ok(!edges.has(from + ':' + to))
      edges.add(from + ':' + to)
    }
    for (const edge of edges) assert.ok(edges.has(edge.split(':').reverse().join(':')))
  }
  const root = (await new NodeIO().readBinary(await glb(f, { product: options }))).getRoot()
  const count = root
    .listMeshes()
    .reduce((sum, m) => sum + m.listPrimitives()[0].getIndices()!.getCount() / 3, 0)
  assert.equal(count, result.report.detail!.triangles)
})

test('three remapped sweep slices keep matching material boundaries and normals', () => {
  const c = compose('Bands')
  const a = c.mat('cable', '#222222'),
    b = c.mat('stripe', '#ff8800')
  c.add('box', a, [0, 0, 0], [1, 1, 20])
  const points = Array.from({ length: 49 }, (_, i): [number, number, number] => [i, 0.002 * i * i, 0])
  const bands = c.bandedTube(
    points.slice(1).map((_, i) => (i >= 16 && i < 32 ? b : a)),
    points,
    0.5,
    ['round', 'flat'],
  )
  c.light([0, 0, 10], 5, 100)
  const f = evaluate(c.scene([0, -30, 10], [0, 0, 0], 60))
  const options = { maxDeviationMm: 0.05 }
  const result = productSelection(f.model, options)
  assert.deepEqual(result, productSelection(f.model, options, wasm))
  assert.equal(result.report.detail!.reducedMeshes, 3)
  const [left, center, right] = bands.map((id) => result.reduced.get(f.model.objects[id].mesh)!)
  for (const attr of ['positions', 'normals'] as const) {
    assert.deepEqual(left[attr]!.slice(-96), center[attr]!.slice(0, 96))
    assert.deepEqual(center[attr]!.slice(-96), right[attr]!.slice(0, 96))
  }
  const shared = structuredClone(f.model)
  const obj = shared.objects[bands[1]]
  shared.objects.stretched = {
    ...obj,
    matrix: new Matrix4().makeScale(1, 2000, 1).multiply(new Matrix4().fromArray(obj.matrix)).toArray(),
  }
  assert.equal(productSelection(shared, options).reduced.has(obj.mesh), false)
})
