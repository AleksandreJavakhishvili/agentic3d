import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Ray, Triangle, Vector3 } from 'three'
import { evaluate, openPhysics } from '../src/sdk.js'
import { nearby } from '../src/physics/mesh-query.js'
import { terrainRay } from '../src/physics/terrain.js'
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
      const geometry = { ...mesh, grid: { rows, cols } }
      const { faces } = indexedSurface(mesh)
      const point = new Vector3()
      function check(center: Vector3, r: number) {
        const expected = faces
          .filter(
            ({ triangle }) =>
              triangle.closestPointToPoint(center, point).distanceToSquared(center) <= r * r,
          )
          .map(({ triangle }) => key(triangle))
        const actual = Array.from(nearby(geometry, center, r), key)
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

test('finite terrain rays agree with every triangle from above, below, inside and across rows', () => {
  const random = seededRandom(981)
  const rows = 11,
    cols = 19
  const heights = Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => random() * 0.95 + 0.05),
  )
  for (const diagonal of ['rising', 'falling']) {
    const mesh = evaluate({
      ...example,
      shapes: { basin: { kind: 'heightfield', heights, diagonal, creaseAngle: 0 } },
    }).model.meshes['procedural-basin']
    const { faces } = indexedSurface(mesh)
    const point = new Vector3()
    function compare(ray: Ray, range: number) {
      let distance = Infinity
      for (const {
        triangle: { a, b, c },
      } of faces) {
        if (ray.intersectTriangle(a, b, c, false, point))
          distance = Math.min(distance, point.distanceTo(ray.origin))
      }
      const hit = terrainRay(mesh, { rows, cols }, ray, range)
      assert.equal(hit?.distance, distance <= range ? distance : undefined)
      if (hit) {
        const t = faces[hit.index].triangle
        assert.ok(ray.intersectTriangle(t.a, t.b, t.c, false, point))
        assert.equal(hit.distance, point.distanceTo(ray.origin))
        assert.deepEqual(hit.normal, t.getNormal(point))
      }
    }
    for (let i = 0; i < 500; i++) {
      const from = new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(3)
      const to = new Vector3(random() - 0.5, random() - 0.5, random() - 0.5)
      compare(new Ray(from, to.sub(from).normalize()), i % 2 ? 4 : random())
    }
    for (const x of [-0.5, 0, 0.5]) {
      compare(new Ray(new Vector3(x, 0, -1), new Vector3(0, 0, 1)), 0.5)
      compare(new Ray(new Vector3(x, 0, -1), new Vector3(0, 0, 1)), 0.4999)
      compare(new Ray(new Vector3(1, x, -0.45), new Vector3(-1, 0, 0)), 1)
    }
  }
})
for (const backend of ['native', 'rapier']) {
  test(
    backend + ' rotated terrain rays and sphere casts agree with the same generic mesh',
    async (t) => {
      const frame = evaluate({
        ...example,
        parts: { ...example.parts, terrain: { ...example.parts.terrain, rotation: [0, 90, 0] } },
        physics: { ...example.physics, backend, bodies: { terrain: { type: 'fixed', shape: 'box' } } },
      })
      const { model } = frame
      const w = await openPhysics(frame)
      t.after(() => w.free())
      const control = await openPhysics({
        ...frame,
        model: {
          objects: { ...model.objects, terrain: { ...model.objects.terrain, mesh: 'plain' } },
          meshes: { ...model.meshes, plain: model.meshes['procedural-basin'] },
        },
      })
      t.after(() => control.free())
      const rays = [-25.4, -14.1, 1.2, 12.5, 22.9, 31].map((z) => ({
        origin: [20, 2.3, 6 + z] as [number, number, number],
        direction: [-1, 0, 0] as [number, number, number],
        maxDistance: 40,
        surface: 'mesh' as const,
      }))
      const casts = rays.map((r) => ({ ...r, shape: { type: 'sphere' as const, radius: 0.5 } }))
      assert.ok(w.castRays(rays)[0])
      assert.deepEqual(w.castRays(rays), control.castRays(rays))
      assert.ok(w.castShapes(casts)[0])
      assert.deepEqual(w.castShapes(casts), control.castShapes(casts))
      const { castHits, castMisses } = w.castReport(
        [casts[2], casts[5]].map((q) => ({ ...q, verify: true })),
      )
      const count = model.meshes['procedural-basin'].indices.length / 3
      assert.equal(castHits[0]?.order?.status, 'first')
      assert.equal(castHits[0]?.order?.others, count - 1)
      assert.equal(castMisses![1]?.pairs, count)
    },
  )
  test(backend + ' walker crosses cell seams on the basin floor', async (t) => {
    const w = await openPhysics(
      evaluate({
        ...example,
        parts: { ...example.parts, ball: { ...example.parts.ball, shape: 'box', position: [-5, 0, 5] } },
        physics: {
          ...example.physics,
          backend,
          bodies: {
            ...example.physics.bodies,
            ball: { type: 'kinematic', shape: 'box', walk: { speed: 20 } },
          },
        },
      }),
    )
    t.after(() => w.free())
    for (let i = 0; i < 100; i++) {
      w.moveCharacter('ball', { x: 1, y: 0 })
      w.step()
      assert.equal(w.characters()!.ball.ground, 'terrain')
    }
    const [x, , z] = w.transforms().ball.slice(12, 15)
    assert.ok(Math.abs(x - 5) < 1e-3 && Math.abs(z - 5) < 1e-3, JSON.stringify({ x, z }))
  })
}
