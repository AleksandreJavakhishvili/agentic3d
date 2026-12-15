import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openStudio, sceneSchema } from '../src/sdk.js'
import example from '../examples/terrain.json' with { type: 'json' }

const region = { name: 'basin', x: 2, y: 1, width: 3, height: 2 }
const changes = {
  heightEdits: {
    basin: [
      { x: 2, y: 1, width: 3, height: 2, fill: 0.5 },
      {
        x: 3,
        y: 1,
        values: [
          [0.75, 0.5],
          [0.5, 0.75],
        ],
      },
    ],
  },
}
const field = '/shapes/basin/heights/1/3'

test('region previews, commits, history and replay share the exact grid', async (t) => {
  const a = openStudio(),
    b = openStudio()
  t.after(() => {
    a.close()
    b.close()
  })
  const scene = sceneSchema.parse(example)
  const { revision: base } = await a.call('replace', {
    base: (await a.call('inspect', {})).revision,
    label: 'basin',
    scene,
  })
  const before = await a.call('height_region', region)
  const preview = await b.call('height_region', { ...region, changes })
  assert.deepEqual(preview, {
    revision: base,
    columns: 7,
    rows: 5,
    name: 'basin',
    x: 2,
    y: 1,
    values: [
      [0.5, 0.75, 0.5],
      [0.5, 0.5, 0.75],
    ],
  })
  assert.deepEqual(await a.call('height_region', region), before)
  const reviewed = await b.call('review_edit', { base, changes, offset: 1, limit: 1 })
  assert.equal(reviewed.total, 6)
  assert.deepEqual(reviewed.changes, [{ path: field, kind: 'changed', before: 0.25, after: 0.75 }])
  const saved = await a.call('edit', { base, label: 'plateau', changes, select: [field] })
  assert.deepEqual(saved.fields[field], { value: 0.75 })
  assert.deepEqual((await a.call('diff', { base, offset: 1, limit: 1 })).changes, reviewed.changes)
  assert.deepEqual(await b.call('height_region', { ...region, revision: base }), before)
  assert.deepEqual(await b.call('height_region', region), { ...preview, revision: saved.revision })
  const disjoint = { heightEdits: { basin: [{ x: 0, y: 0, values: [[0.8]] }] } }
  await assert.rejects(b.call('edit', { base, label: 'stale', changes: disjoint }), /conflict/)
  const retry = await b.call('review_edit', { base, changes: disjoint })
  assert.equal(retry.canApply, true)
  assert.equal(retry.revision, saved.revision)
  const same = await b.call('review_edit', { base, changes })
  assert.equal(same.canApply, true)
  assert.equal(same.total, 0)
  const explicit = {
    heightEdits: {
      basin: [
        { x: 3, y: 1, values: [[0.75]] },
        { x: 3, y: 1, values: [[0.25]] },
      ],
    },
  }
  const conflict = await b.call('review_edit', { base, changes: explicit })
  assert.equal(conflict.canApply, false)
  assert.deepEqual(conflict.conflicts, [field])
  const merged = await b.call('edit', {
    base: retry.revision,
    label: 'rim',
    changes: disjoint,
    select: [field, '/shapes/basin/heights/0/0'],
  })
  assert.deepEqual(merged.fields, {
    [field]: { value: 0.75 },
    '/shapes/basin/heights/0/0': { value: 0.8 },
  })
  const restored = await a.call('restore', { base: merged.revision, label: 'original', revision: base })
  assert.deepEqual(restored.scene, scene)
})
test('invalid blocks fail atomically and resizing requires a new review', async (t) => {
  const s = openStudio()
  t.after(() => s.close())
  const { revision: base } = await s.call('replace', {
    base: (await s.call('inspect', {})).revision,
    label: 'basin',
    scene: sceneSchema.parse(example),
  })
  for (const block of [
    { x: 6, y: 4, values: [[0.1, 0.2]] },
    { x: 0, y: 0, values: [[0.5], [0.4, 0.3]] },
    { x: 0, y: 0, values: [[0]] },
    { x: 1, y: 4, width: 1, height: 2, fill: 0.9 },
  ]) {
    await assert.rejects(
      s.call('edit', {
        base,
        label: 'invalid',
        changes: { heightEdits: { basin: [...changes.heightEdits.basin, block] } },
      }),
    )
  }
  await assert.rejects(s.call('height_region', { ...region, name: 'missing' }), /Expected heightfield/)
  await assert.rejects(s.call('height_region', { ...region, x: 6 }), /exceeds/)
  const shapes = sceneSchema.parse(example).shapes!
  await assert.rejects(
    s.call('edit', { base, label: 'mixed', changes: { ...changes, shapes } }),
    /replace and patch/,
  )
  assert.equal((await s.call('inspect', { select: [] })).revision, base)
  const resized = {
    ...example.shapes.basin,
    kind: 'heightfield' as const,
    heights: example.shapes.basin.heights.slice(0, 4),
  }
  await s.call('edit', { base, label: 'resize', changes: { shapes: { basin: resized } } })
  const review = await s.call('review_edit', { base, changes })
  assert.equal(review.canApply, false)
  assert.deepEqual(review.conflicts, ['/shapes/basin'])
})

test('temporary height edits update terrain contacts on both backends without writing the scene', async (t) => {
  const s = openStudio()
  t.after(() => s.close())
  const { revision } = await s.call('replace', {
    base: (await s.call('inspect', {})).revision,
    label: 'contacts',
    scene: sceneSchema.parse(example),
  })
  const plateau = { heightEdits: { basin: [{ x: 2, y: 1, width: 3, height: 3, fill: 0.5 }] } }
  for (const backend of ['native', 'rapier'] as const) {
    for (const [temporary, expected] of [
      [plateau, 8],
      [undefined, 5],
    ] as const) {
      const report = await s.call('simulate', { steps: 240, backend, changes: temporary })
      const z = report.frames.at(-1)!.transforms.ball[14]
      assert.ok(Math.abs(z - expected) < 0.03, JSON.stringify({ backend, z, expected }))
    }
  }
  assert.equal((await s.call('inspect', { select: [] })).revision, revision)
})
