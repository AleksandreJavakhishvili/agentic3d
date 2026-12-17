import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openStudio, patchSchema } from '../src/sdk.js'
import { patch } from '../src/scene.js'
import { Store } from '../src/store.js'

test('set shares pointer syntax and UTF-16 limits with select and requires 1–32 finite numbers', () => {
  const limit = '/a' + '😀'.repeat(119)
  const full = Object.fromEntries(Array.from({ length: 32 }, (_, i) => ['/x/' + i, i]))
  for (const set of [full, { [limit]: 0 }, { '/a~1b/~0': -0.1 }]) patchSchema.parse({ set })
  for (const set of [
    null,
    [],
    {},
    { ...full, '/x/32': 0 },
    { [limit + 'a']: 0 },
    { '/exposure': 0, ['__proto__']: 1 },
    ...['', 'bad', '/bad~', '/~2', '/version', '/generator', '/generator/x'].map((path) => ({
      [path]: 1,
    })),
    ...[null, false, '1', [], {}, Infinity, -Infinity, NaN].map((value) => ({ '/exposure': value })),
  ])
    assert.equal(patchSchema.safeParse({ set }).success, false)
})

test('set runs last without writing through to the scene or mixed patch inputs', (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const scene = db.get().scene
  const eye: [number, number, number] = [1, 2, 3]
  const changes = { camera: { eye }, set: { '/camera/eye/1': 7, '/lights/key/power': 500 } }
  const before = structuredClone(scene)
  const next = patch(scene, changes)
  assert.deepEqual(next.camera.eye, [1, 7, 3])
  assert.equal(next.lights.key.power, 500)
  assert.throws(() => patch(scene, { ...changes, set: { ...changes.set, '/missing': 1 } }))
  assert.deepEqual(eye, [1, 2, 3])
  assert.deepEqual(scene, before)
})

test('SDK validates numeric targets atomically and protects whole arrays during review', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base, scene } = await studio.call('inspect', {})
  await assert.rejects(studio.call('inspect', { select: ['/' + '😀'.repeat(120)] }))
  const edit = (set: Record<string, number>) =>
    studio.call('edit', { base, label: 'adjust', changes: { set }, select: Object.keys(set) })
  for (const path of [
    '/name',
    '/name/length',
    '/camera',
    '/camera/eye',
    '/camera/eye/3',
    '/camera/eye/01',
    '/camera/eye/-1',
    '/camera/eye/length',
    '/constructor/length',
    '/lights/missing/power',
  ])
    await assert.rejects(edit({ '/exposure': 1, [path]: 2 }), /existing numeric field/)
  await assert.rejects(edit({ '/exposure': 9 }))
  const saved = await edit({ '/camera/eye/0': 10, '/lights/key/power': 500 })
  assert.deepEqual(saved.fields, { '/camera/eye/0': { value: 10 }, '/lights/key/power': { value: 500 } })
  const review = (set: Record<string, number>) => studio.call('review_edit', { base, changes: { set } })
  const stale = await review({ '/camera/eye/1': 2, '/lights/key/power': scene.lights.key.power })
  assert.equal(stale.canApply, false)
  assert.deepEqual(stale.conflicts, ['/camera/eye', '/lights/key/power'])
  assert.equal((await review({ '/lights/key/size': 20, '/camera/eye/0': 10 })).canApply, true)
})
