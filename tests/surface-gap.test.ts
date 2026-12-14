import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Euler, Matrix4, Vector3 } from 'three'
import { surfaceGap } from '../src/surface-gap.js'
import { openStudio, evaluate } from '../src/sdk.js'
import tea from '../examples/subdivision.json' with { type: 'json' }
import example from '../examples/mesh.json' with { type: 'json' }

function close(a: number, b: number) {
  assert.ok(Math.abs(a - b) < 1e-8, a + ' vs ' + b)
}
function triangles(a: number[], b: number[], expected: number) {
  const mesh = (positions: number[]) => ({ positions, indices: [0, 1, 2] })
  const part = (mesh: string) => ({ mesh, material: 'clay', matrix: new Matrix4().toArray() })
  const model = { objects: { a: part('a'), b: part('b') }, meshes: { a: mesh(a), b: mesh(b) } }
  for (const [first, second] of [
    ['a', 'b'],
    ['b', 'a'],
  ]) {
    const gap = surfaceGap(model, first, second)
    close(gap.distance, expected)
    close(new Vector3(...gap.first.point).distanceTo(new Vector3(...gap.second.point)), expected)
  }
}
test('exact surface witnesses include edge interiors, face interiors and coplanar contacts', () => {
  const floor = [-3, -3, 0, 3, -3, 0, 0, 3, 0]
  triangles(floor, [0, 0, 2, 0, 1, 3, 1, 0, 3], 2)
  triangles(floor, [0, 0, 2, 0, 0, -1, 5, 5, -2], 0)
  triangles([-2, 0, 0, 2, 0, 0, 0, -1, -1], [0, -2, 2, 0, 2, 2, 1, 1, 3], 2)
  triangles(floor, [-3, 2, 0, 3, 2, 0, 0, -5, 0], 0)
  triangles(floor, [3, 3, 0, 3, 4, 0, 4, 3, 0], Math.sqrt(7.2))
})

const block = { shape: 'box', dimensions: [2, 2, 2], position: [0, 0, 0], material: 'clay' }
const fixture = {
  ...example,
  parts: {
    parent: { ...block, dimensions: [5, 2, 3], rotation: [0, 0, 90] },
    child: { ...block, parent: 'parent', position: [4, 0, 0] },
    stand: { ...block, position: [0, 10, 0] },
  },
}
test('fit converts world displacement to parent coordinates and verifies the complete patch', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Fit',
    scene: JSON.parse(JSON.stringify(fixture)),
  })
  const pair = { first: 'child', second: 'stand' }
  const plan = await studio.call('surface_gap', {
    ...pair,
    changes: { parts: { child: { dimensions: [4, 2, 2] }, stand: { position: [0, 12, 0] } } },
    targetGap: 0.25,
  })
  close(plan.distance, 5)
  close(plan.fit!.verified.distance, 0.25)
  assert.equal((await studio.call('inspect', {})).revision, revision)
  const saved = await studio.call('edit', { base: revision, label: 'Seat', changes: plan.fit!.changes })
  close(saved.scene.parts!.child.position[0], 8.75)
  close((await studio.call('surface_gap', pair)).distance, 0.25)
  close((await studio.call('surface_gap', { ...pair, revision })).distance, 4)
  const seat = await studio.call('surface_gap', { ...pair, targetGap: 0 })
  close(seat.fit!.verified.distance, 0)
  await assert.rejects(
    studio.call('surface_gap', { first: 'parent', second: 'child', targetGap: 0 }),
    /parent/,
  )
  await assert.rejects(studio.call('surface_gap', { ...pair, targetGap: 1 }), /smaller/)
  await assert.rejects(studio.call('surface_gap', { ...pair, first: 'stand' }), /different/)
  await assert.rejects(studio.call('surface_gap', { ...pair, first: 'missing' }), /Unknown/)
})
test('nested shells retain their unsigned gap and refined tea service meets its ground', () => {
  const scene = { ...fixture, parts: { outer: { ...block, dimensions: [10, 10, 10] }, inner: block } }
  close(surfaceGap(evaluate(scene).model, 'outer', 'inner').distance, 4)
  close(surfaceGap(evaluate(tea).model, 'cupFoot', 'ground').distance, 0)
})
test('animation samples evaluated surfaces and refuses to fit an animated pose', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = {
    ...fixture,
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.stand.position',
          keys: [
            { time: 0, value: [0, 10, 0] },
            { time: 1, value: [0, 6, 0] },
          ],
        },
      ],
    },
  }
  await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Approach',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const args = { first: 'stand', second: 'child', time: 0.5 }
  close((await studio.call('surface_gap', args)).distance, 2)
  await assert.rejects(studio.call('surface_gap', { ...args, targetGap: 0 }), /static/)
})

test('rotated boxes with coplanar side faces agree with analytic local gaps', () => {
  for (let i = 0; i < 100; i++) {
    const rotation = [i * 5.2, 2.13 * i, -3.18 * i]
    const offset = [i % 7, 2 + (i % 5), 3 + (i % 9)],
      dimensions = [1.6, 3.2, 2.78]
    const expected = Math.hypot(...offset.map((v, j) => Math.max(0, v - dimensions[j])))
    const box = { ...block, rotation, dimensions }
    const position = new Vector3(...offset)
      .applyEuler(new Euler(...rotation.map((a) => (a * Math.PI) / 180)))
      .toArray()
    const { model } = evaluate({ ...example, parts: { one: box, two: { ...box, position } } })
    const gap = surfaceGap(model, 'one', 'two')
    close(gap.distance, expected)
  }
})
