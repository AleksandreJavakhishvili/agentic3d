import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

test('SDK edits nested models, shares revisions, and exports reproducible assets', async (t) => {
  const { openStudio } = await import('../src/sdk.js')
  const a = openStudio(),
    b = openStudio()
  t.after(() => {
    a.close()
    b.close()
  })
  const { revision } = await a.call('inspect', {})
  const imported = await a.call('import_obj', {
    base: revision,
    label: 'Triangle',
    name: 'face',
    text: 'v 0 0 0\nv 2 0 0\nv 0 1 0\nf 1 2 3',
  })
  const { revision: base } = await b.call('edit', {
    base: imported.revision,
    label: 'Parent',
    changes: {
      parts: {
        leaf: {
          shape: 'mesh',
          asset: 'face',
          material: 'metal',
          dimensions: [2, 1, 1],
          position: [1, 0, 0],
          parent: 'box',
        },
        box: {
          shape: 'box',
          material: 'metal',
          dimensions: [4, 6, 1],
          position: [0, 0, 4],
          rotation: [0, 0, 90],
        },
      },
    },
  })
  const { objects } = await a.call('objects', { offset: 180 })
  const pos = objects.find((o) => o.name === 'leaf')!.matrix.slice(12, 15)
  assert.ok(Math.abs(pos[0]) < 1e-8)
  assert.deepEqual(pos.slice(1), [1, 4])
  await assert.rejects(
    b.call('edit', { base, label: 'Loop', changes: { parts: { box: { parent: 'leaf' } } } }),
    /cycle/,
  )
  await assert.rejects(
    a.call('edit', { base, label: 'Orphan', changes: { parts: { box: null } } }),
    /Missing parent/,
  )
  const out = await a.call('export', {})
  const manifest = JSON.parse(readFileSync(out.manifest, 'utf8'))
  for (const [file, path] of [
    ['scene.json', out.project],
    ['model.glb', out.asset],
  ]) {
    assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), manifest.sha256[file])
  }
  assert.equal(manifest.revision, base)
  assert.ok(manifest.meshes['asset-face'])
  a.close()
  await assert.rejects(a.call('inspect', {}), /closed/)
})

test('simulation backend override is local to an agent call', async (t) => {
  const { openStudio, sceneSchema } = await import('../src/sdk.js')
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = sceneSchema.parse(JSON.parse(readFileSync('examples/marble-run.json', 'utf8')))
  const { revision: base } = await studio.call('inspect', {})
  await studio.call('replace', { base, scene, label: 'Twin race' })
  const before = await studio.call('inspect', {})
  const trial = await studio.call('simulate', { backend: 'rapier', steps: 20 })
  assert.equal(trial.backend, 'rapier3d-compat')
  assert.equal((await studio.call('simulate', { steps: 20 })).backend, 'exploratium-spheres-v1')
  assert.deepEqual(await studio.call('inspect', {}), before)
})
