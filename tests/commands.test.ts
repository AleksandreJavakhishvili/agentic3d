import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execute } from '../src/commands.js'
import { Store } from '../src/store.js'
import form from '../examples/form.json' with { type: 'json' }

test('two clients commit atomically, reject stale edits, restore snapshots and reopen', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ex-store-'))
  const path = join(dir, 'scene.sqlite')
  const a = new Store(path),
    b = new Store(path)
  t.after(() => {
    a.close()
    b.close()
    rmSync(dir, { recursive: true })
  })
  const original = a.get()
  const edit = {
    base: 1,
    label: 'Blue, side lit',
    changes: {
      materials: { stone: { color: '#abcdee' } },
      lights: { key: { power: 500 } },
      parameters: { innerDiameter: 18 },
    },
  }
  await execute(a, 'edit', edit)
  const updated = b.get()
  assert.equal(updated.scene.materials.stone.color, '#abcdee')
  assert.equal(updated.scene.materials.stone.ior, 2.417)
  assert.equal(updated.scene.lights.key.power, 500)
  assert.equal(updated.scene.parameters.innerDiameter, 18)
  await assert.rejects(execute(b, 'edit', edit), /conflict/)
  await execute(b, 'restore', { revision: 1, base: 2, label: 'Reset' })
  assert.deepEqual(a.get(), { revision: 3, scene: original.scene })
  assert.deepEqual(b.get(2), updated)
  const c = new Store(path)
  assert.deepEqual(c.get(), a.get())
  c.close()
})
test('invalid requests leave history unchanged', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  for (const changes of [
    { name: '  ' },
    { camera: { span: 0 } },
    { materials: { stone: { color: 'blue' } } },
    { lights: { key: { size: -1 } } },
    { parameters: { oops: 1 } },
    { parameters: { constructor: 2 } },
    { generator: 'torus' },
    { camera: { eye: [0, 0, 0], target: [0, 0, 0] } },
  ]) {
    await assert.rejects(execute(db, 'edit', { base: 1, label: 'invalid', changes }))
  }
  assert.equal(db.history().length, 1)
})
test('replace generator and inspect scene without jewelry dependencies', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  await execute(db, 'replace', { base: 1, label: 'Demo', scene: form })
  assert.equal(db.get().scene.parameters.tube, 2.5)
  assert.equal(((await execute(db, 'inspect', {})) as { objects: number }).objects, 1)
  await assert.rejects(
    execute(db, 'edit', { base: 2, label: 'Invalid', changes: { parameters: { tube: 8 } } }),
  )
})
test('agent can inspect world bounds of a paginated subset by material', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const result = (await execute(db, 'objects', { material: 'stone', limit: 1 })) as {
    total: number
    objects: { bounds: { min: number[]; max: number[] } }[]
  }
  assert.equal(result.total, 47)
  assert.equal(result.objects.length, 1)
  const { min, max } = result.objects[0].bounds
  assert.ok(min.every((v, i) => v < max[i]))
})
