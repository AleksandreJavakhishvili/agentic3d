import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openStudio, sceneSchema } from '../src/sdk.js'
import { sha256 } from '../src/digest.js'
import tea from '../examples/subdivision.json' with { type: 'json' }

test('bounded responses follow pinned revisions, writes and restore', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base, scene } = await studio.call('inspect', {})
  const select = [
    '/materials/stone/color',
    '/camera/eye/1',
    '/camera/eye/01',
    '/camera/eye/length',
    '/lights/missing',
    '/__proto__',
    '/constructor',
  ]
  const result = await studio.call('inspect', { select })
  assert.ok(!('scene' in result))
  assert.deepEqual(result.fields[select[0]], { value: scene.materials.stone.color })
  assert.deepEqual(result.fields[select[1]], { value: scene.camera.eye[1] })
  for (const key of select.slice(2)) assert.deepEqual(result.fields[key], { missing: true })
  const change = { base, label: 'cool', changes: { materials: { stone: { color: '#bbccdd' } } }, select }
  for (const bad of [['bad'], ['/bad~x'], Array(33).fill('/name'), ['/' + 'a'.repeat(240)]])
    await assert.rejects(studio.call('edit', { ...change, select: bad }))
  assert.equal((await studio.call('inspect', { select: [] })).revision, base)
  const saved = await studio.call('edit', change)
  assert.deepEqual(saved.fields[select[0]], { value: '#bbccdd' })
  assert.ok(!('scene' in saved))
  await assert.rejects(studio.call('edit', change), /conflict/)
  const diff = await studio.call('diff', { base })
  const key = diff.changes[0].path
  const pinned = await studio.call('inspect', { revision: base, select: [key] })
  assert.deepEqual(pinned.fields[key], { value: diff.changes[0].before })
  assert.deepEqual(saved.fields[key], { value: diff.changes[0].after })
  const restored = await studio.call('restore', {
    base: saved.revision,
    label: 'restore',
    revision: base,
    select,
  })
  assert.deepEqual(restored.fields, result.fields)
  const path = '/assets/melon/positions'
  const loaded = await studio.call('replace', {
    base: restored.revision,
    label: 'tea',
    scene: sceneSchema.parse(tea),
    select: [path, path + '/0', '/materials/stone'],
  })
  const json = JSON.stringify(tea.assets.melon.positions)
  assert.deepEqual(loaded.fields[path], { bytes: Buffer.byteLength(json), sha256: sha256(json) })
  assert.deepEqual(loaded.fields[path + '/0'], { value: tea.assets.melon.positions[0] })
  assert.deepEqual(loaded.fields['/materials/stone'], { missing: true })
  assert.ok(JSON.stringify(loaded).length < 512)
  assert.equal(JSON.stringify((await studio.call('inspect', {})).scene.assets!.melon.positions), json)
})
