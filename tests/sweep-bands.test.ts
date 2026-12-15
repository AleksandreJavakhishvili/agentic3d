import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { NodeIO } from '@gltf-transform/core'
import { compose, evaluate, openStudio } from '../src/sdk.js'
import { glb } from '../src/glb.js'
import { joinSweeps } from '../src/join-sweeps.js'
import { patch } from '../src/scene.js'
import type { Geometry } from '../src/types.js'

type Point = [number, number, number]
const origin: Point = [0, 0, 0],
  eye: Point = [5, -10, 3]
const path: Point[] = [
  [0, 0, 0],
  [2, 0, 0],
  [2, 2, 0],
  [0, 2, 0.5],
]

function corners(mesh: Geometry) {
  return mesh.indices.map((i) => [
    ...mesh.positions.slice(3 * i, 3 * i + 3),
    ...mesh.normals!.slice(3 * i, 3 * i + 3),
  ])
}
for (const mode of ['open', 'loop', 'roundStart', 'roundEnd', 'roundBoth'])
  test('banded tube preserves every position, normal and triangle through GLB ' + mode, async () => {
    const { mat, tube, bandedTube, scene } = compose('Cable')
    const a = mat('ink', '#224455'),
      b = mat('lime', '#aabb22')
    const closed = mode === 'loop'
    const caps: import('../src/modeling.js').SweepCaps | undefined = mode.startsWith('round')
      ? [mode === 'roundEnd' ? 'flat' : 'round', mode === 'roundStart' ? 'flat' : 'round']
      : undefined
    const route = closed ? [...path, origin] : path
    const radius = closed ? [0.1, 0.2, 0.15, 0.1, 0.1] : [0.1, 0.2, 0.15, 0.1]
    const colors = closed ? [a, a, b, a] : [a, a, b]
    assert.throws(() => bandedTube([a], route, radius), /one material/)
    const ids = bandedTube(colors, route, radius, caps)
    assert.equal(ids.length, closed ? 3 : 2)
    const reference = tube(a, route, radius, caps)
    const source = scene(eye, origin, 6)
    const frame = evaluate(JSON.parse(JSON.stringify(source)))
    const { objects, meshes } = frame.model
    const whole = meshes[objects[reference].mesh]
    const expected = corners(whole)
    assert.equal(
      expected.length,
      3 *
        32 *
        (2 * (route.length - 1) +
          (closed ? 0 : 2 + 14 * (caps?.filter((c) => c === 'round').length ?? 0))),
    )
    const actual = ids.flatMap((key) => {
      assert.deepEqual(objects[key].matrix, objects[reference].matrix)
      const mesh = meshes[objects[key].mesh]
      assert.equal(new Set(mesh.indices).size, mesh.positions.length / 3)
      return corners(mesh)
    })
    assert.deepEqual(actual, expected)
    const doc = await new NodeIO().readBinary(await glb(frame))
    const exported = ids.flatMap((key) => {
      const prim = doc
        .getRoot()
        .listNodes()
        .find((n) => n.getName() === key)!
        .getMesh()!
        .listPrimitives()[0]
      assert.equal(prim.getMaterial()!.getName(), objects[key].material)
      return corners({
        positions: Array.from(prim.getAttribute('POSITION')!.getArray()!),
        normals: Array.from(prim.getAttribute('NORMAL')!.getArray()!),
        indices: Array.from(prim.getIndices()!.getArray()!),
      })
    })
    assert.deepEqual(
      exported,
      expected.map((v) => v.map(Math.fround)),
    )
    for (const sweepSpans of [
      [0, 0],
      [0, route.length],
      [2, 1],
    ] as [number, number][])
      assert.throws(() => evaluate(patch(source, { parts: { [ids[0]]: { sweepSpans } } })))
    assert.throws(
      () => evaluate(patch(source, { parts: { [ids[0]]: { shape: 'box' } } })),
      /Expected sweep/,
    )
  })

test('revisioned join keeps IDs, transforms and materials and rejects gaps atomically', async (t) => {
  const { mat, tube, scene } = compose('Bent connector')
  const first = tube(mat('a', '#aabbcc'), [origin, [2, 0, 0]], 0.2)
  const second = tube(mat('b', '#112233'), [origin, [2, 0, 0]], 0.2)
  const input = scene(eye, origin, 6)
  input.parts![second].rotation = [0, 0, 90]
  input.parts![second].position = [2, 1, 0]
  const f = evaluate(input)
  const args = [first, second]
  assert.throws(() => joinSweeps(f, args, first), /already exists/)
  assert.throws(() => joinSweeps(f, [first, first], 'joint'), /distinct/)
  const store = openStudio()
  t.after(() => store.close())
  const { revision: base } = await store.call('replace', { base: 1, label: 'Separate', scene: input })
  const request = { base, label: 'Joined', asset: 'joint', parts: args }
  await assert.rejects(store.call('join_sweeps', { ...request, parts: [second, first] }), /Mismatched/)
  assert.equal((await store.call('inspect', {})).revision, base)
  const out = await store.call('join_sweeps', request)
  assert.equal(out.revision, base + 1)
  const { scene: joined } = await store.call('inspect', {})
  const shape = joined.shapes!.joint
  assert.ok(shape.kind === 'sweep')
  assert.equal(shape.path.length, 3)
  assert.ok(Math.abs(shape.path[2][0] - 2) < 1e-9 && Math.abs(shape.path[2][1] - 2) < 1e-9)
  for (const [i, key] of args.entries()) {
    assert.deepEqual(joined.parts![key].sweepSpans, [i, i + 1])
    assert.equal(joined.parts![key].material, input.parts![key].material)
  }
  await assert.rejects(store.call('join_sweeps', request), /conflict/)
})

test('rounded sweeps keep endpoint coordinates and remove caps at joined seams', () => {
  const { mat, tube, scene } = compose('Rod')
  const ink = mat('ink', '#222222')
  const a = tube(ink, [origin, [0, 0, 2]], 0.25, ['round', 'round'])
  const b = tube(
    ink,
    [
      [0, 0, 2],
      [0, 0, 4],
    ],
    0.25,
    ['round', 'flat'],
  )
  const frame = evaluate(scene(eye, origin, 6))
  const change = joinSweeps(frame, [a, b], 'rod')
  const rod = change.shapes.rod
  assert.ok(rod.kind === 'sweep')
  assert.deepEqual(rod.caps, ['round', 'flat'])
  assert.deepEqual(rod.path, [origin, [0, 0, 2], [0, 0, 4]])
  assert.deepEqual(change.parts[a].dimensions, [0.5, 0.5, 4.25])
  assert.deepEqual(change.parts[b].position, [0, 0, 1.875])
})

test('round caps reject closed paths and collision across a narrow opening', () => {
  const { tube } = compose('Split ring')
  const route: Point[] = [
    [0, 0, 0],
    [3, 0, 0],
    [3, 3, 0],
    [-3, 3, 0],
    [-3, 0, 0],
    [-0.4, 0, 0],
  ]
  tube('ink', route, 0.25)
  assert.throws(() => tube('ink', route, 0.25, ['round', 'round']), /clearance/)
  assert.throws(() => tube('ink', [...path, origin], 0.25, ['flat', 'round']), /Closed sweep/)
})
