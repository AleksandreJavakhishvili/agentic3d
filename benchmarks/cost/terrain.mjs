// Both agents know the grid's ID and target rectangle. Only the replacement
// needs the rest of the current shape to preserve the surrounding samples.
import assert from 'node:assert/strict'
import { withMcp, recordCalls } from './client.mjs'
import example from '../../examples/terrain.json' with { type: 'json' }
const heights = Array.from({ length: 128 }, (_, y) =>
  Array.from({ length: 128 }, (_, x) => (10 + ((x * 7 + y * 11) % 80)) / 100),
)
const scene = { ...example, shapes: { basin: { kind: 'heightfield', heights, diagonal: 'falling' } } }
const region = { x: 60, y: 60, width: 8, height: 8 }
const patch = { ...region, fill: 0.5 }
async function trial(local) {
  return withMcp(['--compact', '--tools', 'replace,inspect,height_region,edit'], async (client) => {
    const { call, messages } = recordCalls(client)
    const fixture = await call('replace', { base: 1, label: 'Fixture', scene, select: [] })
    const before = local
      ? await call('height_region', { name: 'basin', ...region })
      : await call('inspect', {})
    assert.equal(before.revision, fixture.revision)
    const original = local
      ? before.values
      : before.scene.shapes.basin.heights.slice(60, 68).map((row) => row.slice(60, 68))
    assert.deepEqual(
      original,
      heights.slice(60, 68).map((row) => row.slice(60, 68)),
    )
    let changes
    if (local) changes = { heightEdits: { basin: [patch] } }
    else {
      const shape = before.scene.shapes.basin
      for (let y = 60; y < 68; y++) shape.heights[y].fill(0.5, 60, 68)
      changes = { shapes: { basin: shape } }
    }
    const saved = await call('edit', {
      base: before.revision,
      label: 'Level plateau',
      changes,
      select: ['/shapes/basin/heights'],
    })
    assert.equal(saved.revision, fixture.revision + 1)
    const digest = saved.fields['/shapes/basin/heights'].sha256
    assert.ok(digest)
    return { digest, messages }
  })
}
const full = await trial(false)
const regionEdit = await trial(true)
assert.equal(full.digest, regionEdit.digest)
console.log(JSON.stringify({ full: full.messages, region: regionEdit.messages }))
