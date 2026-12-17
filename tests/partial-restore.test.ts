import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openStudio } from '../src/sdk.js'
import { commands } from '../src/commands.js'
import { copyRestorePaths } from '../src/revisions.js'
import { Store } from '../src/store.js'

test('only and keep copy in opposite directions, support select and allow full undo', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const original = await studio.call('inspect', {})
  const { camera } = original.scene
  const changed = await studio.call('replace', {
    base: original.revision,
    label: 'Move camera',
    scene: {
      ...original.scene,
      name: 'Moved',
      exposure: original.scene.exposure === 1 ? 2 : 1,
      camera: {
        ...camera,
        eye: [camera.eye[0] + 1, camera.eye[1] + 2, camera.eye[2]],
        focusDistance: null,
      },
    },
  })
  const args = { base: changed.revision, revision: original.revision, label: 'Reset X' }
  const partial = await studio.call('restore', {
    ...args,
    only: ['/camera/eye/0', '/name'],
    select: ['/camera/eye', '/name', '/exposure'],
  })
  assert.deepEqual(partial.fields, {
    '/camera/eye': { value: [camera.eye[0], camera.eye[1] + 2, camera.eye[2]] },
    '/name': { value: original.scene.name },
    '/exposure': { value: changed.scene.exposure },
  })
  await assert.rejects(studio.call('restore', { ...args, keep: ['/name'] }), /conflict/)
  const kept = await studio.call('restore', {
    ...args,
    base: partial.revision,
    keep: ['/camera/eye/1', '/camera/focusDistance'],
  })
  assert.deepEqual(kept.scene, {
    ...original.scene,
    camera: { ...camera, eye: [camera.eye[0], camera.eye[1] + 2, camera.eye[2]], focusDistance: null },
  })
  const undo = await studio.call('restore', {
    base: kept.revision,
    revision: changed.revision,
    label: 'Undo',
  })
  assert.deepEqual(undo.scene, changed.scene)
})

test('restore validates pointer lists and UTF-16 limits', () => {
  const args = { base: 1, revision: 1, label: 'Invalid' }
  const paths = Array.from({ length: 32 }, (_, i) => '/parts/p' + i)
  const limit = '/a' + '😀'.repeat(119)
  for (const key of ['only', 'keep']) {
    const valid = (value: unknown) =>
      commands.restore.schema.safeParse({ ...args, [key]: value }).success
    assert.ok(valid(paths))
    assert.ok(valid([limit, '/a~1b', '/a', '/a~0b']))
    for (const value of [
      null,
      '/name',
      [],
      [1],
      [''],
      ['name'],
      ['/bad~'],
      ['/bad~2'],
      ['/version'],
      ['/version/x'],
      ['/generator'],
      ['/generator/x'],
      ['/name', '/name'],
      ['/camera', '/camera/eye'],
      ['/camera/eye/0', '/camera'],
      [...paths, '/name'],
      [limit + 'x'],
    ])
      assert.equal(valid(value), false, JSON.stringify(value))
  }
})

test('missing paths and invalid combinations fail atomically without pulling dependencies', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const part = {
    shape: 'box' as const,
    dimensions: [1, 1, 1] as [number, number, number],
    position: [0, 0, 0] as [number, number, number],
    material: 'metal',
  }
  const saved = store.edit(1, 'Pair', { parts: { stand: part, top: { ...part, parent: 'stand' } } })
  const base = store.edit(saved.revision, 'Remove', { parts: { stand: null, top: null, spare: part } })
  const restore = (options: Record<string, unknown>) =>
    commands.restore.run(store, {
      base: base.revision,
      revision: saved.revision,
      label: 'Pair',
      ...options,
    })
  await assert.rejects(restore({ only: ['/name'], keep: ['/camera'] }), /only or keep/)
  for (const path of [
    '/parts/spare',
    '/constructor',
    '/camera/eye/01',
    '/camera/eye/-',
    '/camera/eye/3',
  ])
    await assert.rejects(restore({ only: ['/parts/stand', path] }), /source/)
  await assert.rejects(restore({ keep: ['/parts/top'] }), /source/)
  await assert.rejects(restore({ only: ['/parts/top/position'] }), /destination parent/)
  await assert.rejects(restore({ only: ['/parts/top'] }), /parent/)
  assert.deepEqual(store.get(), base)
  await restore({ only: ['/parts/top', '/parts/stand'] })
  assert.deepEqual(store.get().scene.parts, { ...saved.scene.parts, spare: part })
})

test('escaped keys are decoded and destination arrays cannot grow', (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const source = store.get().scene
  const destination = store.get().scene
  source.parameters['a/b~c'] = 42
  copyRestorePaths(source, destination, ['/parameters/a~1b~0c'])
  assert.equal(destination.parameters['a/b~c'], 42)
  destination.camera.eye.pop()
  assert.throws(() => copyRestorePaths(source, destination, ['/camera/eye/2']), /array index/)
})
