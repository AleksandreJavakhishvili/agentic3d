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

test('normal edits preserve geometry, split sharp edges and restore the original revision', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const fixture = structuredClone(example)
  // Two perpendicular triangles, with two shared corners and a stray bound.
  const wedge = {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, -2, 0, 0],
    indices: [0, 1, 2, 1, 0, 3],
    normals: Array(5).fill([0, 0, -1]).flat(),
  }
  const { revision, scene } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Normal fixture',
    scene: JSON.parse(JSON.stringify({ ...fixture, assets: { wedge } })),
  })
  const preview = (degrees: number) =>
    studio.call('audit_meshes', {
      revision,
      asset: 'wedge',
      changes: { recomputeNormals: { wedge: degrees } },
    })
  assert.equal((await preview(89)).meshes[0].vertices, 7)
  assert.equal((await preview(90)).meshes[0].vertices, 5)
  assert.equal((await preview(180)).meshes[0].normals?.opposingTriangles, 0)
  for (const angle of [-1, 181, NaN]) await assert.rejects(preview(angle))
  const changes = { recomputeNormals: { wedge: 90 } }
  const edit = () => studio.call('edit', { base: revision, label: 'Shade', changes })
  const saved = await edit()
  const repaired = saved.scene.assets!.wedge
  assert.deepEqual(repaired.indices, wedge.indices)
  assert.deepEqual(repaired.positions, wedge.positions)
  assert.ok(Math.abs(repaired.normals![1] - Math.SQRT1_2) < 1e-10)
  assert.ok(Math.abs(repaired.normals![2] - Math.SQRT1_2) < 1e-10)
  assert.ok(!('recomputeNormals' in saved.scene))
  await assert.rejects(edit(), /conflict/)
  await assert.rejects(
    studio.call('edit', {
      base: saved.revision,
      label: 'Missing',
      changes: { recomputeNormals: { wedge: 0, absent: 180 } },
    }),
    /Unknown mesh/,
  )
  const restored = await studio.call('restore', { base: saved.revision, revision, label: 'Undo' })
  assert.deepEqual(restored.scene, scene)
})

test('flat shading and non-manifold fans never accidentally weld disconnected surfaces', async () => {
  const { recomputeNormals } = await import('../src/mesh.js')
  const quad = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], indices: [0, 1, 2, 0, 2, 3] }
  const flat = recomputeNormals(quad, 0)
  assert.deepEqual(
    flat.indices.flatMap((i) => flat.positions.slice(3 * i, 3 * i + 3)),
    quad.indices.flatMap((i) => quad.positions.slice(3 * i, 3 * i + 3)),
  )
  assert.equal(new Set(flat.indices).size, 6)
  const shared = { positions: [...quad.positions, 0, 0, 1], indices: [...quad.indices, 0, 2, 4] }
  const split = recomputeNormals(shared, 180)
  assert.equal(new Set(split.indices).size, 9)
  assert.equal(auditMesh(split).edges.nonManifold, 0)
  assert.throws(() => recomputeNormals({ ...quad, indices: [0, 1, 2, 2, 1, 0] }, 180), /cancel/)
})

const panel = {
  positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
  indices: [0, 1, 2, 0, 2, 3],
  normals: Array(4).fill([0, 0, -1]).flat(),
}

test('normal planning respects pages and excludes missing normals, correct shading and winding conflicts', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const assets = {
    a: panel,
    b: { ...panel, indices: [0, 1, 2, 0, 3, 2] },
    c: { ...panel, normals: panel.normals.map((v) => -v) },
    d: { positions: panel.positions, indices: panel.indices },
  }
  await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Audit fixture',
    scene: JSON.parse(JSON.stringify(example)),
  })
  const page = await studio.call('audit_meshes', { changes: { assets }, planRepairs: true, limit: 1 })
  assert.deepEqual(page.normalPlan?.changes, { recomputeNormals: { a: 120 } })
  const all = await studio.call('audit_meshes', { changes: { assets }, planRepairs: true })
  assert.deepEqual(
    all.normalPlan?.issues.map((i) => i.name),
    ['a', 'b'],
  )
  assert.match(all.normalPlan!.issues[1].reason, /winding/)
  assert.deepEqual(all.normalPlan?.changes, page.normalPlan?.changes)
  const verified = await studio.call('audit_meshes', {
    changes: { assets, ...page.normalPlan!.changes },
    asset: 'a',
    planRepairs: true,
  })
  assert.deepEqual(verified.normalPlan?.issues, [])
  assert.equal(verified.meshes[0].normals?.opposingCorners, 0)
})

test('normal planner retries at a harder crease when area weighting flips a small face', async () => {
  const { prepareNormals } = await import('../src/mesh.js')
  const wedge = {
    ...panel,
    positions: [0, 0, 0, 1, 0, 0, 0, 10, 0, 0, 0.4, 0.9],
    indices: [0, 1, 2, 1, 0, 3],
  }
  const { repaired, normalPlan } = prepareNormals({ wedge })
  assert.equal(normalPlan.changes.recomputeNormals.wedge, 90)
  assert.equal(normalPlan.issues[0].addedVertices, 2)
  assert.equal(auditMesh(repaired.wedge).normals?.opposingCorners, 0)
  assert.equal(wedge.positions.length, 12)
})

test(
  'render normal policies preserve the revision and record only verified temporary repairs',
  { skip: !process.env.TEST_RENDER },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Panel',
      scene: JSON.parse(JSON.stringify({ ...example, assets: { wedge: panel } })),
    })
    for (const normalPolicy of ['preserve', 'check', 'repair'] as const) {
      const result = await studio.call('render', {
        normalPolicy,
        width: 64,
        height: 64,
        samples: 1,
        revision,
      })
      if (normalPolicy === 'preserve') assert.equal(result.normalPlan, undefined)
      else assert.deepEqual(result.normalPlan?.changes, { recomputeNormals: { wedge: 120 } })
      const shots = await studio.call('renders', { revision, includeScene: true })
      const asset = shots.find((s) => s.png === result.png)!.scene!.assets!.wedge
      assert.equal(auditMesh(asset).normals?.opposingTriangles, normalPolicy === 'repair' ? 0 : 2)
    }
    assert.equal((await studio.call('inspect', {})).revision, revision)
    assert.equal(
      (await studio.call('audit_meshes', { asset: 'wedge' })).meshes[0].normals?.opposingTriangles,
      2,
    )
  },
)
