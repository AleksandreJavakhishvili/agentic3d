import './isolated.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { NodeIO } from '@gltf-transform/core'
import { subdivide } from '../src/subdivision.js'
import { auditMesh } from '../src/mesh.js'
import { evaluate, openStudio } from '../src/sdk.js'
import example from '../examples/mesh.json' with { type: 'json' }
import tea from '../examples/subdivision.json' with { type: 'json' }

const square = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], indices: [0, 1, 2, 0, 2, 3] }
const tetra = {
  positions: [1, 1, 1, -1, -1, 1, -1, 1, -1, 1, -1, -1],
  indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3],
}
test('Loop masks handle valence three, interior edges, curved and pinned borders', () => {
  const closed = subdivide(tetra, { levels: 1 })
  assert.deepEqual(closed.positions.slice(0, 3), [0.25, 0.25, 0.25])
  assert.deepEqual(closed.positions.slice(12, 15), [0, 0.5, 0])
  assert.equal(closed.positions.length, 30)
  assert.deepEqual(auditMesh(closed).edges, { boundary: 0, nonManifold: 0, windingConflicts: 0 })
  const plane = subdivide(square, { levels: 1 })
  assert.deepEqual(plane.positions.slice(0, 3), [0.125, 0.125, 0])
  assert.deepEqual(plane.positions.slice(12, 15), [0.5, 0, 0])
  assert.equal(auditMesh(plane).edges.boundary, 8)
  assert.deepEqual(
    subdivide(square, { levels: 3, pinBoundary: true }).positions.slice(0, 12),
    square.positions,
  )
})
test('explicit crease chains survive repeated subdivision and split shading only on those edges', () => {
  const creases: [number, number][] = [
    [0, 1],
    [2, 1],
    [2, 0],
    [0, 3],
    [1, 3],
    [2, 3],
  ]
  const hard = subdivide(tetra, { levels: 2, creases })
  assert.deepEqual(hard.positions.slice(0, 12), tetra.positions)
  assert.equal(hard.indices.length / 3, 64)
  assert.equal(hard.positions.length / 3, 4 * 15)
  const normals = new Set<string>()
  for (let i = 0; i < hard.positions.length; i += 3)
    normals.add(
      hard
        .normals!.slice(i, i + 3)
        .map((x) => x.toFixed(9))
        .join(','),
    )
  assert.equal(normals.size, 4)
})
test('invalid topology, unsupported creases and excess work fail before export', () => {
  assert.throws(() => subdivide(square, { levels: 1, creases: [[1, 3]] }), /existing edge/)
  for (const indices of [
    [0, 1, 2, 0, 3, 2],
    [0, 1, 2, 0, 2, 3, 0, 1, 2],
    [0, 1, 2, 0, 2, 1],
  ]) {
    assert.throws(() => subdivide({ ...square, indices }, { levels: 1 }), /face fan|manifold|duplicate/)
  }
  assert.throws(
    () =>
      subdivide(
        { positions: [...square.positions, -1, 0, 0], indices: [0, 1, 2, 0, 3, 4] },
        { levels: 1 },
      ),
    /face fan/,
  )
  assert.throws(() => subdivide(tea.assets.cup, { levels: 5 }), /triangle limit/)
  assert.throws(
    () => evaluate({ ...example, subdivision: { absent: { levels: 1 } } }),
    /Unknown subdivision/,
  )
})
test('tea service preserves six control assets and clean shared topology', () => {
  const { scene, model } = evaluate(tea)
  assert.deepEqual(scene.assets, tea.assets)
  for (const [name, asset] of Object.entries(tea.assets)) {
    const mesh = model.meshes['asset-' + name]
    const audit = auditMesh(mesh)
    assert.equal(mesh.indices.length, asset.indices.length * 64)
    assert.deepEqual(audit.edges, { boundary: 0, nonManifold: 0, windingConflicts: 0 })
    assert.equal(audit.normals?.opposingTriangles, 0)
  }
})
test('agents preview, save, export and remove subdivision with revision conflict checks', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Cage',
    scene: JSON.parse(JSON.stringify(example)),
  })
  const changes = { subdivision: { wedge: { levels: 2 } } }
  const preview = await studio.call('audit_meshes', { changes, evaluated: true })
  assert.equal(preview.meshes[0].triangles, 128)
  assert.equal((await studio.call('audit_meshes', {})).meshes[0].triangles, 8)
  await assert.rejects(
    studio.call('audit_meshes', { changes, evaluated: true, planRepairs: true }),
    /source assets/,
  )
  const saved = await studio.call('edit', { base: revision, label: 'Smooth', changes })
  const result = await studio.call('export', { revision: saved.revision, shot: false })
  const scene = JSON.parse(readFileSync(result.project, 'utf8'))
  assert.deepEqual(scene.assets, example.assets)
  assert.deepEqual(scene.subdivision, changes.subdivision)
  const glb = await new NodeIO().read(result.asset)
  assert.equal(glb.getRoot().listMeshes()[0].listPrimitives()[0].getIndices()?.getCount(), 384)
  const stale = await studio.call('review_edit', {
    base: revision,
    changes: { assets: { wedge: square } },
  })
  assert.equal(stale.canApply, false)
  assert.deepEqual(stale.conflicts, ['/subdivision/wedge'])
  const back = await studio.call('edit', {
    base: saved.revision,
    label: 'Cage',
    changes: { subdivision: { wedge: null } },
  })
  assert.equal(
    (await studio.call('audit_meshes', { revision: back.revision, evaluated: true })).meshes[0]
      .triangles,
    8,
  )
})
