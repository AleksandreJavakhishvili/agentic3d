import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openStudio } from '../src/sdk.js'
import { capBoundaries, describeBoundaries } from '../src/boundaries.js'
import { auditMesh } from '../src/mesh.js'
import example from '../examples/mesh.json' with { type: 'json' }

const tube = {
  positions: [0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0, 0, 0, 1, 2, 0, 1, 2, 2, 1, 0, 2, 1],
  indices: [0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7],
}
test('caps selected loops in reverse winding without moving original vertices', () => {
  assert.equal(describeBoundaries(tube).count, 2)
  const one = capBoundaries(tube, [1])
  assert.equal(auditMesh(one).edges.boundary, 4)
  const both = capBoundaries(one, [7])
  assert.deepEqual(both.positions.slice(0, 24), tube.positions)
  assert.deepEqual(auditMesh(both).edges, { boundary: 0, nonManifold: 0, windingConflicts: 0 })
  assert.equal(tube.indices.length, 24)
})
test('boundary selection rejects duplicates, open sheets, nonplanar and ambiguous rims', () => {
  assert.throws(() => capBoundaries(tube, [0, 1]), /one vertex/)
  assert.throws(() => capBoundaries(tube, [1, 1]), /Duplicate/)
  assert.throws(() => capBoundaries(tube, [9]), /Unknown/)
  assert.throws(() => capBoundaries({ ...tube, indices: [0, 1, 2, 0, 2, 3] }, [0]), /overlap/)
  assert.throws(
    () => capBoundaries({ ...tube, positions: [...tube.positions.slice(0, -1), 2] }, [4]),
    /planar/,
  )
  assert.throws(() => capBoundaries({ ...tube, indices: [0, 1, 2, 0, 5, 6] }, [0]), /Branching/)
})
test('agents can preview, audit and save capped assets with normals', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Tube',
    scene: JSON.parse(JSON.stringify({ ...example, assets: { wedge: tube } })),
  })
  const before = await studio.call('audit_meshes', { boundaries: true })
  const vertices = before.meshes[0].boundaries!.loops.map((l) => l.vertex)
  const changes = { capBoundaries: { wedge: vertices }, recomputeNormals: { wedge: 180 } }
  const after = await studio.call('audit_meshes', { boundaries: true, changes })
  assert.equal(after.meshes[0].boundaries?.count, 0)
  assert.equal(after.meshes[0].normals?.opposingCorners, 0)
  assert.equal((await studio.call('inspect', {})).revision, base)
  await studio.call('edit', { base, label: 'Close ends', changes })
  assert.equal((await studio.call('audit_meshes', {})).meshes[0].edges.boundary, 0)
})
