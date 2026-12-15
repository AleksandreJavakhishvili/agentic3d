import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { topology, nextCorner } from '../src/mesh.js'
import { evaluate, openPhysics, type RayQuery } from '../src/sdk.js'
import example from '../examples/terrain.json' with { type: 'json' }

function terrain(heights: number[][], diagonal = 'rising') {
  return evaluate({ ...example, shapes: { basin: { kind: 'heightfield', heights, diagonal } } })
}
test('heightfield validates the grid and closes rectangular boundaries with consistent winding', () => {
  for (const grid of [
    [[1, 1]],
    [[1], [1]],
    [
      [1, 1],
      [1, 1, 1],
    ],
    [
      [1, 1],
      [0, 1],
    ],
    [
      [1, 1],
      [1.01, 1],
    ],
  ])
    assert.throws(() => terrain(grid))
  for (const diagonal of ['rising', 'falling']) {
    const mesh = terrain(
      [
        [1, 0.25, 0.5],
        [0.25, 0.5, 0.25],
      ],
      diagonal,
    ).model.meshes['procedural-basin']
    const { edges, degenerate, faces } = topology(mesh)
    assert.equal(degenerate, 0)
    for (const { uses, first, second } of edges.values()) {
      assert.equal(uses, 2)
      assert.equal(mesh.indices[first], mesh.indices[nextCorner(second)])
      assert.equal(mesh.indices[second], mesh.indices[nextCorner(first)])
    }
    for (let i = 2; i < 12; i += 3) assert.ok(faces[i] > 0)
  }
})
const down: RayQuery = {
  origin: [0, 0, 30],
  direction: [0, 0, -1],
  maxDistance: 40,
  surface: 'mesh',
  exclude: ['ball'],
}
test('cell diagonal controls interpolation and changing a peak preserves other elevations', async (t) => {
  for (const [diagonal, peak, expected] of [
    ['rising', 1, 9],
    ['rising', 0.75, 7.5],
    ['falling', 1, 3],
  ] as const) {
    const w = await openPhysics(
      terrain(
        [
          [peak, 0.25],
          [0.25, 0.5],
        ],
        diagonal,
      ),
    )
    t.after(() => w.free())
    const [center, corner] = w.castRays([down, { ...down, origin: [30, 20, 30] }])
    assert.equal(30 - center!.distance, expected)
    assert.equal(30 - corner!.distance, 6)
  }
})
for (const backend of ['native', 'rapier']) {
  test(backend + ' sphere settles on the measured basin floor below the proxy box', async (t) => {
    const w = await openPhysics(evaluate({ ...example, physics: { ...example.physics, backend } }))
    t.after(() => w.free())
    const [floor, slope] = w.castRays([down, { ...down, origin: [15, 0, 30] }])
    assert.equal(30 - floor!.distance, 3)
    assert.equal(30 - slope!.distance, 4.5)
    let touched = false
    for (let i = 0; i < 240; i++) {
      w.step()
      touched ||= w.contacts().some(([a, b]) => a === 'ball' && b === 'terrain')
    }
    assert.ok(touched)
    const [x, y, z] = w.motion('ball').centerMm
    assert.ok(Math.hypot(x, y, z - 5) < 0.03, JSON.stringify({ x, y, z }))
  })
}
