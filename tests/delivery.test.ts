import { home } from './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { NodeIO, getBounds } from '@gltf-transform/core'
import { PNG } from 'pngjs'
import { evaluate, openStudio } from '../src/sdk.js'
import example from '../examples/mesh.json' with { type: 'json' }

const box = { shape: 'box', dimensions: [2, 2, 4], material: 'clay', position: [0, 0, 4] }
const scene = evaluate({
  ...example,
  parts: {
    stage: { ...box, dimensions: [100, 100, 2], position: [0, 0, -1] },
    left: { ...box, position: [-2, 0, 4] },
    right: { ...box, position: [2, 0, 4] },
  },
}).scene
const ground = { floor: 'stage', requireContacts: ['left', 'right'] }
async function setup() {
  const studio = openStudio()
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Test delivery',
    scene,
  })
  return { studio, revision }
}

test('required supports must touch and belong to the delivered selection', async (t) => {
  const { studio, revision } = await setup()
  t.after(() => studio.close())
  await assert.rejects(
    studio.call('deliver_product', {
      revision,
      ground,
      changes: { parts: { right: { position: [2, 0, 5] } } },
    }),
    /floating: right/,
  )
  await assert.rejects(
    studio.call('deliver_product', { revision, ground, product: { exclude: ['right'] } }),
    /omitted from product/,
  )
  await assert.rejects(
    studio.call('ground_assembly', {
      base: revision,
      label: 'Bad selection',
      ...ground,
      parts: ['left'],
    }),
    /outside grounding selection/,
  )
  assert.deepEqual(readdirSync(join(home, 'exports')), [])
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

test(
  'a pinned delivery replays without changing history or the current design',
  { skip: !process.env.TEST_RENDER },
  async (t) => {
    const { studio, revision } = await setup()
    t.after(() => studio.close())
    const result = await studio.call('deliver_product', {
      revision,
      ground,
      changes: { materials: { clay: { color: '#204433' } } },
      product: { heightMm: 200, turntableSeconds: 4 },
      backend: 'cpu',
      width: 96,
      height: 80,
      samples: 2,
    })
    const read = (file: string) => readFileSync(join(result.folder, file))
    const manifest = JSON.parse(read('delivery.json').toString())
    for (const name of ['product.glb', 'scene.json', 'result.png'])
      assert.equal(manifest.sha256[name], createHash('sha256').update(read(name)).digest('hex'))
    assert.equal(PNG.sync.read(read('result.png')).width, 96)
    const edited = evaluate(JSON.parse(read('scene.json').toString())).scene
    assert.equal(edited.materials.clay.color, '#204433')
    assert.deepEqual(edited.camera, scene.camera)
    assert.deepEqual(edited.parts!.left.position, [-2, 0, 2])
    assert.deepEqual(result.ground?.verifiedContacts, ground.requireContacts)
    const root = (await new NodeIO().readBinary(read('product.glb'))).getRoot()
    assert.equal(root.listAnimations().length, 1)
    assert.deepEqual(
      root
        .listNodes()
        .filter((n) => n.getMesh())
        .map((n) => n.getName())
        .sort(),
      ['left', 'right'],
    )
    const { min, max } = getBounds(root.listScenes()[0])
    assert.ok(Math.abs(max[1] - min[1] - 0.2) < 1e-7)
    assert.equal((await studio.call('inspect', {})).revision, revision)
    const next = await studio.call('replace', {
      base: revision,
      label: 'Different scene',
      scene: evaluate(example).scene,
    })
    const replay = await studio.call('deliver_product', manifest.request)
    assert.notEqual(replay.folder, result.folder)
    assert.deepEqual(replay.sha256, result.sha256)
    assert.equal((await studio.call('inspect', {})).revision, next.revision)
  },
)
