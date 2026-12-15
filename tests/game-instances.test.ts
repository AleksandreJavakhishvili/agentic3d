import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import * as T from 'three'
import orbit from '../examples/orbit-arcade.json' with { type: 'json' }
import { detailFlight } from '../examples/sunskip-detail.js'
import { buildMeshes } from '../src/game/meshes.js'
import { evaluate } from '../src/scene.js'
import { observeGame } from '../src/game/observe.js'

const batches = (world: T.Scene) =>
  world.children.filter((o): o is T.InstancedMesh => o instanceof T.InstancedMesh)
test('instance batches keep interactive, reparented and adaptive meshes independent', () => {
  const frame = detailFlight()
  const world = new T.Scene()
  const { meshes, setupInstances } = buildMeshes(world, frame, 'isle0peak', ['isle1peak'])
  const parent = new T.Group()
  parent.add(meshes.get('isle2peak')!)
  setupInstances(['isle3peak'])
  assert.ok(batches(world).length > 0)
  for (const id of ['ring0', 'ring3', 'isle0peak', 'isle1peak', 'isle3peak'])
    assert.equal(meshes.get(id)!.parent, world)
  assert.equal(meshes.get('isle2peak')!.parent, parent)
  assert.equal(meshes.get('isle4peak')!.parent, null)
})
test('sandbox instance matrices, visibility, culling bounds and winding follow poses', () => {
  const frame = evaluate({ ...orbit, game: { ...orbit.game, instancing: true } })
  const world = new T.Scene()
  const { meshes, setupInstances } = buildMeshes(world, frame)
  for (const mesh of meshes.values()) mesh.matrixAutoUpdate = false
  const deck = meshes.get('deck')!
  const sync = setupInstances()!
  const batch = batches(world).find((b) => b.material === deck.material)!
  assert.equal(batch.count, 3)
  assert.ok(batch.castShadow && batch.receiveShadow)
  deck.matrix.makeTranslation(500, 0, 0)
  meshes.get('end0')!.visible = false
  sync()
  assert.equal(batch.count, 2)
  assert.ok(batch.boundingSphere!.containsPoint(new T.Vector3(500, 0, 0)))
  const first = new T.Matrix4()
  batch.getMatrixAt(0, first)
  assert.deepEqual(first.elements, deck.matrix.elements)
  for (const invalid of [
    new T.Matrix4().makeScale(-1, 1, 1),
    new T.Matrix4().makeShear(1, 0, 0, 0, 0, 0),
  ]) {
    deck.matrix.copy(invalid)
    sync()
    assert.equal(batch.count, 1)
    assert.equal(deck.parent, world)
  }
  deck.matrix.identity()
  sync()
  assert.equal(deck.parent, null)
  assert.equal(batch.count, 2)
  deck.visible = meshes.get('end1')!.visible = false
  sync()
  assert.equal(batch.visible, false)
})
test(
  'offline agent review preserves per-object masks and closely matches the original image',
  { skip: !process.env.TEST_CHROME },
  async () => {
    const capture = async (instancing: boolean) => {
      const { scene } = evaluate({ ...orbit, game: { ...orbit.game, instancing } })
      const result = await observeGame(
        { scene, revision: 1 },
        { width: 600, height: 400, watch: ['deck', 'end0', 'end1'] },
      )
      return { result, pixels: PNG.sync.read(readFileSync(result.png)).data }
    }
    const original = await capture(false)
    const batched = await capture(true)
    assert.equal(original.result.segmentationSha256, batched.result.segmentationSha256)
    for (const obj of Object.values(batched.result.observations)) assert.ok(obj.visiblePixels > 0)
    let difference = 0
    for (let i = 0; i < original.pixels.length; i++)
      difference += Math.abs(original.pixels[i] - batched.pixels[i])
    const mean = difference / original.pixels.length
    assert.ok(mean < 1, 'mean absolute channel error ' + mean)
  },
)
