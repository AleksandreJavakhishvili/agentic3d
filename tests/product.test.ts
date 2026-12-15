import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NodeIO, getBounds } from '@gltf-transform/core'
import { evaluate, glb, openStudio } from '../src/sdk.js'
import example from '../examples/mesh.json' with { type: 'json' }

const box = { shape: 'box', material: 'clay', dimensions: [2, 4, 6], position: [0, 0, 0] }
const frame = evaluate({
  ...example,
  parts: {
    stage: { ...box, dimensions: [100, 100, 100] },
    base: { ...box, rotation: [0, 90, 0] },
    top: { ...box, position: [0, 0, 6] },
  },
})
const product = { exclude: ['stage'], heightMm: 200 }
test('static product scales transformed geometry and spacing uniformly without mutating the source', async () => {
  const before = structuredClone(frame)
  const bytes = await glb(frame, { product })
  assert.deepEqual(bytes, await glb(frame, { product: { include: ['base', 'top'], heightMm: 200 } }))
  const root = (await new NodeIO().readBinary(bytes)).getRoot()
  assert.equal(root.listCameras().length, 0)
  assert.equal(root.listExtensionsUsed().length, 0)
  assert.deepEqual(
    root
      .listNodes()
      .filter((n) => n.getMesh())
      .map((n) => n.getName())
      .sort(),
    ['base', 'top'],
  )
  const { min, max } = getBounds(root.listScenes()[0])
  for (const [i, expected] of [0.12, 0.2, 0.08].entries())
    assert.ok(Math.abs(max[i] - min[i] - expected) < 1e-7)
  assert.deepEqual(frame, before)
  for (const options of [
    { include: ['missing'] },
    { ...product, include: ['top'] },
    { exclude: ['base', 'top', 'stage'] },
    { heightMm: 0 },
  ])
    await assert.rejects(glb(frame, { product: options }))
  await assert.rejects(glb(frame, { product, shot: true }), /static/)
  await assert.rejects(glb(frame, { product, motion: {} }), /static/)
})
test('command exports keep full source and record product selection in the manifest', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const source = JSON.stringify(frame.scene)
  const compiled = await studio.call('compile_glb', { source, product })
  assert.equal(compiled.instances, 2)
  assert.equal(compiled.product?.scale, 20)
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: frame.scene,
    label: 'Product',
  })
  const saved = await studio.call('export', { revision, product })
  assert.deepEqual(readFileSync(saved.asset), readFileSync(compiled.asset))
  assert.ok(JSON.parse(readFileSync(saved.project, 'utf8')).parts.stage)
  const manifest = JSON.parse(readFileSync(saved.manifest, 'utf8'))
  assert.equal(manifest.shot, false)
  assert.deepEqual(manifest.product, compiled.product)
})
