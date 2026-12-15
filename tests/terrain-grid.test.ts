import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Triangle, Vector3 } from 'three'
import { evaluate, openPhysics } from '../src/sdk.js'
import { terrainNearby } from '../src/physics/terrain.js'
import { indexedSurface } from '../src/triangle-tree.js'
import { seededRandom } from '../src/random.js'
import example from '../examples/terrain.json' with { type: 'json' }

test('terrain candidates match exhaustive triangle distances across seams, walls and underside', () => {
  const random = seededRandom(4281)
  const key = (t: Triangle) => [t.a, t.b, t.c].map((p) => p.toArray().join(',')).join('|')
  for (const [rows, cols] of [
    [2, 2],
    [7, 3],
    [4, 12],
  ]) {
    const heights = Array.from({ length: rows }, () =>
      Array.from({ length: cols }, () => 0.1 + random() * 0.9),
    )
    for (const diagonal of ['rising', 'falling']) {
      const shape = { kind: 'heightfield', heights, diagonal, creaseAngle: 0 }
      const mesh = evaluate({ ...example, shapes: { basin: shape } }).model.meshes['procedural-basin']
      mesh.positions = mesh.positions.map((v, i) => v * [17, 5, 2][i % 3])
      const { faces } = indexedSurface(mesh)
      const point = new Vector3()
      function check(center: Vector3, r: number) {
        const expected = faces
          .filter(
            ({ triangle }) =>
              triangle.closestPointToPoint(center, point).distanceToSquared(center) <= r * r,
          )
          .map(({ triangle }) => key(triangle))
        const actual = Array.from(terrainNearby(mesh, { rows, cols }, center, r, point), key)
        assert.deepEqual(actual.sort(), expected.sort())
      }
      for (let i = 0; i < rows * cols; i++) check(new Vector3().fromArray(mesh.positions, 3 * i), 1e-10)
      for (let i = 0; i < 160; i++)
        check(new Vector3(20 * random() - 10, 7 * random() - 3.5, 4 * random() - 2), random() ** 2 * 3)
    }
  }
})

test('native CCD intercepts a fast sphere crossing a rotated terrain tile', async (t) => {
  const frame = evaluate({
    ...example,
    parts: {
      terrain: { ...example.parts.terrain, position: [0, 0, 0], rotation: [0, 90, 0] },
      ball: { ...example.parts.ball, position: [8, 0, 0] },
    },
    physics: {
      ...example.physics,
      dt: 0.01,
      gravity: [0, 0, 0],
      bodies: {
        terrain: { ...example.physics.bodies.terrain, restitution: 1 },
        ball: { ...example.physics.bodies.ball, velocity: [-2000, 0, 0], ccd: true, restitution: 1 },
      },
    },
  })
  const w = await openPhysics(frame)
  t.after(() => w.free())
  w.step()
  const motion = w.motion('ball')
  assert.ok(Math.abs(motion.velocityMmS[0] - 2000) < 1e-5, JSON.stringify(motion))
  // Local floor Z = -3. Sphere center travels 9 mm to impact and returns 11 mm.
  assert.ok(Math.abs(motion.centerMm[0] - 10) < 1e-4, JSON.stringify(motion))
})
