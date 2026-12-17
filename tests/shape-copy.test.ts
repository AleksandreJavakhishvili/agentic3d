import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openStudio, patchSchema, sceneSchema } from '../src/sdk.js'
import { patch } from '../src/scene.js'
import example from '../examples/terrain.json' with { type: 'json' }

const scene = sceneSchema.parse({
  ...example,
  parts: { ...example.parts, other: example.parts.terrain },
})
const basin = scene.shapes!.basin
const asset = { copyAs: 'hill', creaseAngle: 25 }
const parts = { terrain: { asset } }

test('copy uses the original shape, isolates nested edits and runs before set', () => {
  assert.equal(basin.kind, 'heightfield')
  const heights = structuredClone(basin.heights)
  const changes = {
    parts: { terrain: { asset, material: 'brass' }, other: { asset: { copyAs: 'flat', heights } } },
    shapes: { basin: { ...basin, creaseAngle: 40 } },
    set: { '/shapes/hill/heights/0/0': 0.4, '/shapes/flat/heights/0/1': 0.3 },
  }
  const before = structuredClone({ scene, changes })
  const next = patch(scene, changes)
  assert.deepEqual(next.parts!.terrain, { ...scene.parts!.terrain, asset: 'hill', material: 'brass' })
  assert.equal(next.parts!.other.asset, 'flat')
  assert.deepEqual(next.shapes!.basin, changes.shapes.basin)
  const hill = structuredClone(basin)
  hill.heights[0][0] = 0.4
  assert.deepEqual(next.shapes!.hill, { ...hill, creaseAngle: 25 })
  const flat = structuredClone(basin)
  flat.heights[0][1] = 0.3
  assert.deepEqual(next.shapes!.flat, flat)
  assert.deepEqual({ scene, changes }, before)
})

test('copies require a fresh shape ID and an existing procedural source of the same kind', () => {
  for (const copyAs of ['', 'bad/id', 'constructor', 'a'.repeat(65)])
    assert.equal(patchSchema.safeParse({ parts: { terrain: { asset: { copyAs } } } }).success, false)
  for (const changes of [
    { parts: { terrain: { asset: { copyAs: 'basin' } } } },
    { parts, shapes: { hill: basin } },
    { parts: { ...parts, other: { asset } } },
    { parts: { missing: { ...scene.parts!.terrain, asset } } },
    { parts: { ball: { shape: 'procedural' as const, asset } } },
    { parts: { terrain: { shape: 'box' as const, asset } } },
    { parts: { terrain: { asset: { ...asset, kind: 'lathe' } } } },
  ])
    assert.throws(() => patch(scene, patchSchema.parse(changes)))
  assert.throws(() => patch({ ...scene, shapes: {} }, { parts, shapes: { basin } }))
})

test('SDK reviews the source and reserved name even when concurrent writes match', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene,
    label: 'shared basin',
  })
  const changes = { parts, set: { '/shapes/hill/creaseAngle': 30 } }
  const review = () => studio.call('review_edit', { base, changes })
  await assert.rejects(
    studio.call('edit', {
      base,
      label: 'invalid override',
      changes: { parts: { terrain: { asset: { ...asset, unknown: 1 } } } },
    }),
  )
  const moved = await studio.call('edit', {
    base,
    label: 'move',
    changes: { set: { '/parts/terrain/position/0': 1 } },
  })
  assert.equal((await review()).canApply, true)
  const saved = await studio.call('edit', { base: moved.revision, label: 'copy', changes })
  assert.equal(saved.scene.parts!.terrain.asset, 'hill')
  assert.equal(saved.scene.parts!.other.asset, 'basin')
  assert.deepEqual(saved.scene.shapes!.hill, { ...basin, creaseAngle: 30 })
  assert.deepEqual(saved.scene.shapes!.basin, basin)
  const occupied = await review()
  assert.equal(occupied.canApply, false)
  assert.ok(occupied.conflicts.includes('/shapes/hill'))
  await studio.call('replace', {
    base: saved.revision,
    label: 'change source',
    scene: { ...scene, shapes: { basin: saved.scene.shapes!.hill } },
  })
  const stale = await review()
  assert.equal(stale.canApply, false)
  assert.deepEqual(stale.conflicts, ['/shapes/basin'])
})
