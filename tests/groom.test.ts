import './isolated.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Vector3 } from 'three'
import { groomGeometry, openStudio, evaluate, type Input } from '../src/sdk.js'
import { auditMesh } from '../src/mesh.js'
import { worldMesh } from '../src/world-geometry.js'
import { rigidWasmFile } from '../src/portable/files.js'
import mesh from '../examples/mesh.json' with { type: 'json' }

const guides: Input<'groom'>['guides'] = [
  [
    [0, 0, 0],
    [0, 0, 3],
    [1, 1, 5],
  ],
  [
    [2, 0, 0],
    [2, 0, 3],
    [4, 1, 5],
  ],
]
const bundle = { guides, count: 5, steps: 5, width: 0.2, radius: 0.03, wave: 0.06, turns: 1.5, seed: 12 }
test('tapered paths are closed, repeatable, and agree across Rust hosts', () => {
  const local = groomGeometry(bundle)
  const wasm = groomGeometry(bundle, new WebAssembly.Module(readFileSync(rigidWasmFile)))
  const audit = auditMesh(local)
  assert.equal(audit.degenerate, 0)
  assert.equal(audit.triangles, 580)
  assert.deepEqual(audit.edges, { boundary: 0, nonManifold: 0, windingConflicts: 0 })
  assert.deepEqual(local.indices, wasm.indices)
  assert.ok(local.positions.every((v, i) => Math.abs(v - wasm.positions[i]) < 1e-10))
  assert.deepEqual(groomGeometry(bundle), local)
  assert.notDeepEqual(groomGeometry({ ...bundle, seed: 9 }), local)
  const more = groomGeometry({ ...bundle, count: 6 })
  const stride = 31 * 3
  for (let i = 0; i < 2; i++)
    assert.deepEqual(
      more.positions.slice(i * 6 * stride, (i * 6 + 5) * stride),
      local.positions.slice(i * 5 * stride, (i + 1) * 5 * stride),
    )
})
test('invalid guide layouts and oversized grooms fail before storage', () => {
  assert.throws(() => groomGeometry({ ...bundle, turns: 4 }), /four intervals/)
  assert.throws(() => groomGeometry({ ...bundle, count: 25000 }), /vertices/)
  assert.throws(
    () => groomGeometry({ ...bundle, guides: [guides[0], guides[1].slice(1)] }),
    /equal control/,
  )
  assert.throws(
    () =>
      groomGeometry({
        ...bundle,
        guides: [
          [
            [0, 0, 0],
            [0, 0, 0],
            [0, 0, 2],
          ],
        ],
      }),
    /coincident/,
  )
})
test('live guide edits retain parent-local placement with compact scene storage', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'start',
    scene: JSON.parse(JSON.stringify(mesh)),
  })
  const report = await studio.call('groom', {
    ...bundle,
    parent: 'front',
    name: 'tuft',
    material: 'slate',
    base,
    label: 'grow',
  })
  assert.equal(report.strands, 10)
  const saved = (await studio.call('inspect', {})).scene
  assert.ok(!saved.assets?.tuft)
  const shape = saved.shapes?.tuft
  assert.ok(shape?.kind === 'groom')
  const before = worldMesh(evaluate(saved).model, 'tuft')
  const origin = new Vector3(...saved.parts!.front.position)
  assert.ok(before.points[0].distanceTo(origin) < 0.24)
  await studio.call('edit', {
    base: report.revision,
    label: 'thicken',
    changes: { groomEdits: { tuft: { count: 8 } } },
  })
  const conflict = await studio.call('review_edit', {
    base: report.revision,
    changes: { groomEdits: { tuft: { count: 7 } } },
  })
  assert.deepEqual(conflict.conflicts, ['/shapes/tuft/count'])
  const independent = await studio.call('review_edit', {
    base: report.revision,
    changes: { groomEdits: { tuft: { clump: 0.8 } } },
  })
  assert.ok(independent.canApply)
  const after = worldMesh(evaluate((await studio.call('inspect', {})).scene).model, 'tuft')
  assert.ok(after.points.length > before.points.length)
  assert.ok(after.points[0].distanceTo(before.points[0]) < 1e-9)
})
