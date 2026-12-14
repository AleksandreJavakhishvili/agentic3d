import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { evaluate, openStudio, type Geometry } from '../src/sdk.js'
import { fuseParts } from '../src/fusion.js'
import gesture from '../examples/gesture.json' with { type: 'json' }
import mesh from '../examples/mesh.json' with { type: 'json' }

const cube = { shape: 'box', material: 'clay', dimensions: [4, 4, 4], position: [0, 0, 0] }
const fixture = { ...mesh, parts: { a: cube, b: { ...cube, position: [2, 0, 0] } } }
const args = { parts: ['a', 'b'], name: 'joined', smooth: 0, resolution: 48 }
function volume({ positions, indices }: Geometry) {
  const at = (i: number) => new Vector3().fromArray(positions, 3 * indices[i])
  let total = 0
  for (let i = 0; i < indices.length; i += 3) total += at(i).dot(at(i + 1).cross(at(i + 2))) / 6
  return total
}

test('fusion welds primitive seams, removes internal faces and preserves world volume', () => {
  const r = fuseParts(evaluate(fixture), args)
  assert.equal(r.components, 1)
  assert.deepEqual(r.audit.edges, { boundary: 0, nonManifold: 0, windingConflicts: 0 })
  assert.ok(Math.abs(volume(r.changes.assets.joined) - 96) < 1)
  r.part.dimensions.forEach((v, i) => assert.ok(Math.abs(v - [6, 4, 4][i]) < 0.01))
  assert.ok(Math.abs(r.part.position[0] - 1) < 0.01)
  const nested = fuseParts(
    evaluate({ ...fixture, parts: { a: cube, b: { ...cube, shape: 'sphere', dimensions: [2, 2, 2] } } }),
    args,
  )
  assert.equal(nested.components, 1)
  assert.ok(Math.abs(volume(nested.changes.assets.joined) - 64) < 1)
})

test('fusion tracks separate shells and rotated child placements', () => {
  const scene = {
    ...fixture,
    parts: { a: { ...cube, rotation: [0, 0, 90] }, b: { ...cube, parent: 'a', position: [8, 0, 0] } },
  }
  const r = fuseParts(evaluate(scene), args)
  assert.equal(r.components, 2)
  assert.ok(Math.abs(r.part.position[1] - 4) < 0.01)
  assert.ok(Math.abs(r.part.dimensions[1] - 12) < 0.01)
  assert.throws(() => fuseParts(evaluate(scene), { ...args, parts: ['a', 'missing'] }), /child/)
})

test('fusion rejects open sheets, name collisions, mixed materials and excessive grids', () => {
  const sheet = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0], indices: [0, 1, 2] }
  const open = evaluate({
    ...fixture,
    assets: { sheet },
    parts: { a: cube, b: { ...cube, shape: 'mesh', asset: 'sheet' } },
  })
  assert.throws(() => fuseParts(open, args), /closed/)
  const frame = evaluate(fixture)
  for (const name of ['a', 'wedge']) assert.throws(() => fuseParts(frame, { ...args, name }), /unused/)
  assert.throws(() => fuseParts(frame, { ...args, parts: ['a', 'a'] }), /Duplicate/)
  assert.throws(() => fuseParts(frame, { ...args, smooth: 1.5, resolution: 160 }), /grid/)
  const mixed = evaluate({ ...fixture, parts: { a: cube, b: { ...cube, material: 'slate' } } })
  assert.throws(() => fuseParts(mixed, args), /material/)
  assert.equal(fuseParts(mixed, { ...args, material: 'clay' }).part.material, 'clay')
})

test('six curved sweeps fuse into one continuous asset, with revision conflicts and restore', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Parts',
    scene: JSON.parse(JSON.stringify(gesture)),
  })
  const request = {
    base,
    label: 'Fuse',
    name: 'glove',
    parts: ['hand', 'thumb', 'index', 'middle', 'ring', 'little'],
    smooth: 2.8,
    resolution: 104,
  }
  const report = await studio.call('fuse_parts', request)
  assert.equal(report.components, 1)
  assert.equal(report.audit.normals?.opposingTriangles, 0)
  assert.equal(report.audit.degenerate, 0)
  const { scene } = await studio.call('inspect', {})
  assert.equal(scene.parts?.hand, undefined)
  assert.equal(scene.parts?.glove.material, 'ivory')
  assert.ok(scene.parts?.pedestal)
  assert.ok(scene.assets?.glove)
  await assert.rejects(studio.call('fuse_parts', { ...request, resolution: 32 }), /conflict/)
  const restored = await studio.call('restore', {
    base: report.revision,
    revision: base,
    label: 'Restore',
  })
  assert.deepEqual(restored.scene, evaluate(gesture).scene)
})

test('rotated solids and indexed imports retain outward shading across tight joins', () => {
  const kinds = ['box', 'sphere', 'cone', 'cylinder', 'mesh']
  for (let i = 0; i < 60; i++) {
    const part = {
      ...cube,
      shape: kinds[i % 5],
      asset: 'wedge',
      dimensions: [2, 3, 4],
      rotation: [i * 13, i * 2, i * 11],
    }
    const frame = evaluate({ ...mesh, parts: { a: part, b: { ...part, position: [0.5, 0.5, 0.5] } } })
    const r = fuseParts(frame, { ...args, smooth: 0.25, resolution: 32 })
    assert.equal(r.audit.normals?.opposingTriangles, 0)
    assert.equal(r.components, 1)
  }
})
