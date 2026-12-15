import assert from 'node:assert/strict'
import test from 'node:test'
import example from '../examples/physics.json' with { type: 'json' }
import { expandedPhysics } from '../src/game/prefabs.js'
import { replay } from '../src/game/session.js'
import { simulate } from '../src/physics.js'
import { evaluate, patch } from '../src/scene.js'
import { patchSchema } from '../src/schema.js'

const { parts, physics, ...base } = example
const pair = {
  ...base,
  prefabs: {
    post: {
      parts: {
        stem: { ...parts.stop, position: [2, 0, 0], rotation: [0, 0, 90] },
        cap: { ...parts.marble, parent: 'stem', position: [4, 0, 0] },
      },
      bodies: { stem: physics.bodies.stop, cap: physics.bodies.marble },
    },
  },
  instances: {
    west: { prefab: 'post', position: [-10, 0, 0], rotation: [0, 0, 90], materials: { cap: 'slate' } },
    east: { prefab: 'post', position: [10, 0, 0] },
  },
  physics: { backend: 'native', bodies: {} },
}

test('prefab poses compose once, reuse geometry and keep scene JSON editable', () => {
  const {
    scene,
    model: { objects },
  } = evaluate(pair)
  assert.equal(scene.parts, undefined)
  assert.deepEqual(scene.physics?.bodies, {})
  assert.deepEqual(evaluate(JSON.parse(JSON.stringify(scene))).model.objects, objects)
  assert.equal(objects.west_cap.mesh, objects.east_cap.mesh)
  assert.equal(objects.west_cap.material, 'slate')
  assert.equal(objects.east_cap.material, 'brass')
  const center = (id: string) => objects[id].matrix.slice(12, 15).map((n) => Math.round(n))
  assert.deepEqual(center('west_cap'), [-14, 2, 0])
  assert.deepEqual(center('east_cap'), [12, 4, 0])
  const changes = patchSchema.parse({ instances: { west: null, east: { position: [10, 1, 0] } } })
  const moved = evaluate(patch(scene, changes))
  assert.equal(moved.model.objects.east_cap.matrix[13], 5)
  assert.equal(moved.model.objects.west_cap, undefined)
  assert.ok(scene.instances?.west)
  const removed = patchSchema.parse({
    prefabs: { post: null },
    instances: { east: null },
    physics: null,
    parts: { tray: parts.tray },
  })
  assert.deepEqual(Object.keys(evaluate(patch(moved.scene, removed)).model.objects), ['tray'])
})

test('prefab bodies participate in simulation alongside direct parts', async () => {
  const frame = evaluate({
    ...pair,
    parts: { tray: parts.tray },
    physics: { backend: 'native', bodies: { tray: physics.bodies.tray } },
  })
  const ids = ['east_cap', 'east_stem', 'tray', 'west_cap', 'west_stem']
  assert.deepEqual(Object.keys(expandedPhysics(frame.scene)!.bodies).sort(), ids)
  const { frames } = await simulate(frame, 1, 1)
  assert.deepEqual(Object.keys(frames[1].transforms).sort(), ids)
  assert.notDeepEqual(frames[1].transforms.west_cap, frames[0].transforms.west_cap)
  assert.deepEqual(frames[1].transforms.east_stem, frames[0].transforms.east_stem)
})

test('reject missing or ambiguous references and enforce the expanded part budget', () => {
  const { post } = pair.prefabs
  const { east } = pair.instances
  assert.throws(() => evaluate({ ...pair, physics: undefined }), /require scene.physics/)
  assert.throws(() => evaluate({ ...pair, prefabs: {} }), /Unknown prefab/)
  assert.throws(() => evaluate({ ...pair, parts: { east_cap: parts.tray } }), /Duplicate object/)
  assert.throws(
    () => evaluate({ ...pair, physics: { bodies: { east_cap: physics.bodies.marble } } }),
    /Duplicate physics body/,
  )
  assert.throws(
    () => evaluate({ ...pair, prefabs: { post: { ...post, bodies: physics.bodies } } }),
    /Unknown prefab body/,
  )
  assert.throws(
    () => evaluate({ ...pair, prefabs: { post: { parts: { cap: post.parts.cap } } } }),
    /Missing parent/,
  )
  assert.throws(
    () => evaluate({ ...pair, instances: { east: { ...east, materials: { bad: 'rim' } } } }),
    /Unknown material override/,
  )
  assert.throws(() => evaluate({ ...pair, instances: { ['a'.repeat(61)]: east } }), /64 characters/)
  const instances = Object.fromEntries(Array.from({ length: 257 }, (_, i) => ['i' + i, east]))
  assert.throws(() => evaluate({ ...pair, instances }), /512 parts/)
})

test('sandbox controllers and actions resolve expanded IDs across independent instances', async () => {
  const frame = evaluate({
    ...pair,
    game: {
      mode: 'sandbox',
      player: 'west_cap',
      goal: 1,
      instructions: 'Activate the east post',
      entities: { west_cap: { controller: { speed: 40 } } },
      rules: [
        {
          on: { type: 'action' },
          actions: [
            { type: 'enable', target: 'east_stem', value: false },
            { type: 'score', amount: 1 },
          ],
        },
      ],
    },
  })
  const result = await replay(frame, [{ x: 1, y: 0, action: true, ticks: 1 }])
  assert.equal(result.status, 'won')
  assert.deepEqual(result.hidden, ['east_stem'])
  assert.ok(result.transforms.west_cap)
})

test('static detail reuses geometry up to the limit and preserves editable identities', () => {
  const details = Object.fromEntries(
    Array.from({ length: 2048 }, (_, i) => [
      'rib' + i,
      { ...parts.stop, shape: 'box', position: [i, 0, 0] },
    ]),
  )
  const scene = { ...base, generator: 'assembly', parts: details }
  const frame = evaluate(scene)
  assert.equal(Object.keys(frame.model.objects).length, 2048)
  assert.equal(Object.keys(frame.model.meshes).length, 1)
  assert.equal(frame.model.objects.rib2047.matrix[12], 2047)
  assert.throws(() => evaluate({ ...scene, parts: { ...details, extra: parts.stop } }), /2048 parts/)
  assert.throws(() => evaluate({ ...scene, physics: { backend: 'native', bodies: {} } }), /512 parts/)
  const children = Object.fromEntries(
    Object.entries(details)
      .slice(1, 514)
      .map(([k, p]) => [k, { ...p, parent: 'rib0' }]),
  )
  assert.throws(
    () => evaluate({ ...scene, parts: { ...details, ...children } }),
    /independent static primitives/,
  )
  assert.equal(
    Object.keys(
      evaluate({ ...scene, parts: { ...details, ...children, rib1: parts.stop } }).model.objects,
    ).length,
    2048,
  )
})
