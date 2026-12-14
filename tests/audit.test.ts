import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { auditMesh } from '../src/inspect.js'
import { openStudio } from '../src/sdk.js'
import example from '../examples/mesh.json' with { type: 'json' }

test('indexed topology separates winding, open edges and invalid normals', () => {
  const quad = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], indices: [0, 1, 2, 0, 2, 3] }
  assert.deepEqual(auditMesh(quad).edges, { boundary: 4, windingConflicts: 0, nonManifold: 0 })
  assert.equal(auditMesh(quad).normals, null)
  assert.equal(auditMesh({ ...quad, indices: [0, 1, 2, 0, 3, 2] }).edges.windingConflicts, 1)
  assert.equal(auditMesh({ ...quad, indices: [...quad.indices, 0, 2, 3] }).edges.nonManifold, 1)
  assert.deepEqual(auditMesh({ ...quad, normals: [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 1] }).normals, {
    opposingCorners: 2,
    opposingTriangles: 2,
    examples: [0, 1],
  })
})
test('asset audit pins revisions and rejects unknown names', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const base = (await studio.call('inspect', {})).revision
  const { revision } = await studio.call('replace', {
    base,
    label: 'Fixture',
    scene: JSON.parse(JSON.stringify(example)),
  })
  const { meshes } = await studio.call('audit_meshes', { revision, asset: 'wedge' })
  assert.equal(meshes[0].edges.boundary, 0)
  assert.equal(meshes[0].triangles, 8)
  await assert.rejects(studio.call('audit_meshes', { asset: 'missing' }), /Unknown mesh/)
  assert.equal((await studio.call('inspect', {})).revision, revision)
})
