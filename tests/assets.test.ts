import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { assetGeometry, assetSchema, importOBJ } from '../src/assets.js'
import scene from '../examples/mesh.json' with { type: 'json' }

const vertices = 'v 1 2 3\nv 5 2 3\nv 5 4 3\nv 1 4 3\n'
const triangle = { positions: [1, 2, 3, 5, 2, 3, 5, 4, 3], indices: [0, 1, 2] }

test('OBJ imports referenced geometry only and triangulates in winding order', () => {
  assert.deepEqual(importOBJ(vertices + 'f 1 2 3'), triangle)
  const quad = importOBJ(
    'mtllib /missing/file.mtl\r\n' +
      vertices +
      'usemtl blue\no test\ng sides\ns off\nf -4 -3 -2 -1 # top',
  )
  assert.deepEqual(quad.indices, [0, 1, 2, 0, 2, 3])
  assert.deepEqual(
    assetGeometry(quad).positions,
    [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0],
  )
  const pentagon = importOBJ(vertices + 'v 0 3 3\nf 5 4 3 2 1')
  assert.equal(pentagon.indices.length, 9)
})

test('OBJ discards UVs and splits vertices on explicit normal seams', () => {
  const source = vertices + 'vt .5 1e-1\nvn 0 0 2\nvn 0 0 -1\n'
  assert.deepEqual(importOBJ(source + 'f 1/1 2/1 3/1'), triangle)
  const mesh = importOBJ(source + 'f 1/1/1 2/1/1 3/1/1\nf 3//-1 2//-1 1//-1')
  assert.deepEqual(mesh.indices, [0, 1, 2, 3, 4, 5])
  assert.deepEqual(mesh.normals, [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, -1, 0, 0, -1])
})

test('unit bounds and inverse transpose normals preserve source data', () => {
  const asset = assetSchema.parse({ ...triangle, normals: [1, 1, 0, 1, 1, 0, 1, 1, 0] })
  const saved = structuredClone(asset)
  const result = assetGeometry(asset)
  assert.ok(Math.abs(result.normals![0] - 2 / Math.sqrt(5)) < 1e-10)
  result.indices.reverse()
  assert.deepEqual(asset, saved)
  const wedge = assetGeometry(assetSchema.parse(scene.assets.wedge))
  for (let i = 0; i < 3; i++) {
    const values = wedge.positions.filter((_, j) => j % 3 === i)
    assert.equal(Math.min(...values), -0.5)
    assert.equal(Math.max(...values), 0.5)
  }
})

test('inline assets reject malformed geometry and have a portable JSON schema', () => {
  assert.ok(z.toJSONSchema(assetSchema).properties)
  for (const invalid of [
    { path: 'x.obj' },
    { positions: [] },
    { positions: [...triangle.positions, 1] },
    ...[Infinity, NaN, 1e20].map((v) => ({ positions: [v, ...triangle.positions.slice(1)] })),
    { positions: new Array(300003).fill(1) },
    { indices: new Array(600003).fill(0) },
    ...[[], [0, 1], [0, 1, 2, 0], [0, 1, 1], [0, 1, 3], [-1, 1, 2], [0, 1.5, 2]].map((indices) => ({
      indices,
    })),
    { normals: [1, 2, 3] },
    { normals: Array(9).fill(0) },
    { normals: Array(9).fill(Infinity) },
  ])
    assert.equal(assetSchema.safeParse({ ...triangle, ...invalid }).success, false)
})

test('OBJ rejects invalid records, references, degenerate and unsupported polygons', () => {
  for (const tail of [
    '',
    'call other.obj',
    'l 1 2',
    'v 1x 2 3',
    'v 1e500 2 3',
    'v 1 2',
    'vn 0 0 0',
    'f 1 2',
    'f 0 2 3',
    'f 1 -5 3',
    'f 1 2 5',
    'f 1 2.0 3',
    'f 1/ 2 3',
    'f 1/1 2 3',
    'f 1//1 2 3',
    'vn 1 0 0\nf 1//1 2 3',
    'f 1 2 1',
    'v 3 2 3\nf 1 2 5',
    'f 1 3 2 4',
    'v 3 3 3\nf 1 2 5 3 4',
    'v 1 4 5\nf 1 2 3 5',
    'v 0 3 3\nf 1 3 5 2 4',
    'f ' + '1 '.repeat(257),
  ])
    assert.throws(() => importOBJ(vertices + tail), tail)
  assert.throws(() => importOBJ(' '.repeat(8_000_001)))
})
