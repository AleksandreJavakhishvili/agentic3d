import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { Vector3, Matrix4 } from 'three'
import { ring, ringParameters } from '../src/ring.js'

test('strict, bounded parameters with usable defaults', () => {
  const defaults = ringParameters.parse({})
  const model = ring({})
  assert.deepEqual(model, ring(defaults))
  // Saved Three.js meshes from before the Rust migration.
  assert.equal(
    createHash('sha256').update(JSON.stringify(model.meshes)).digest('hex'),
    'b61a6d24fc6c3ee9aab4e54f86bdc8fdc5a9a83cb22dbec8e888b939d09fa2a8',
  )
  assert.throws(() => ring({ unknown: 1 }))
  for (const key of Object.keys(defaults)) {
    for (const value of [-100, 100, NaN, Infinity]) assert.throws(() => ring({ [key]: value }))
  }
})

test('three rows wrap the front half with tables facing outward', () => {
  const { objects, meshes } = ring({})
  assert.equal(Object.keys(meshes).length, 3)
  const stones = Object.values(objects).filter((o) => o.material === 'stone')
  assert.equal(stones.length, 47)
  const rows = [0, 0, 0]
  for (const o of Object.values(objects)) {
    assert.ok(meshes[o.mesh])
    const m = new Matrix4().fromArray(o.matrix)
    assert.ok(m.determinant() > 0)
    if (o.material === 'metal') continue
    const p = new Vector3().setFromMatrixPosition(m)
    const axis = new Vector3(0, 0, 1).transformDirection(m)
    assert.ok(p.y < 0)
    rows[Math.sign(p.z) + 1]++
    assert.ok(p.z ? axis.z * Math.sign(p.z) > 0.99 : axis.dot(p.normalize()) > 0.999)
  }
  assert.deepEqual(rows, [16, 15, 16])
})

test('finite geometry with unit normals and consistent triangle winding', () => {
  for (const params of [
    ringParameters.parse({}),
    { innerDiameter: 14, bandWidth: 2.4, tableRatio: 0.53 },
    { innerDiameter: 22, bandWidth: 2.65, tableRatio: 0.61 },
  ]) {
    for (const [name, g] of Object.entries(ring(params).meshes)) {
      const { positions: p, normals: n, indices } = g
      assert.ok(n && n.length === p.length && p.every(Number.isFinite))
      assert.equal(indices.length % 3, 0)
      for (let i = 0; i < n.length; i += 3)
        assert.ok(Math.abs(new Vector3().fromArray(n, i).length() - 1) < 1e-5)
      for (let i = 0; i < indices.length; i += 3) {
        const ids = indices.slice(i, i + 3)
        const [a, b, c] = ids.map((j) => new Vector3().fromArray(p, 3 * j))
        const face = b.sub(a).cross(c.sub(a))
        assert.ok(face.length() > 1e-10, `${name} collapsed at ${i}`)
        face.normalize()
        for (const j of ids) {
          const dot = face.dot(new Vector3().fromArray(n, 3 * j))
          assert.ok(dot > (name === 'brilliant' ? 0.99999 : 0), `${name} at ${i} dot ${dot}`)
        }
      }
    }
  }
})

test('closed brilliant has 33 crown and table facets, 24 pavilion facets and a 64-panel girdle', () => {
  const { positions, indices, normals } = ring({}).meshes.brilliant
  const facets = new Map<string, number>()
  const edges = new Map<string, number>()
  const key = (values: number[], i: number) =>
    values
      .slice(3 * i, 3 * i + 3)
      .map((x) => Math.round(x * 1e6))
      .join(',')
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = indices.slice(i, i + 3)
    for (const [k, id] of triangle.entries()) {
      facets.set(key(normals!, id), normals![3 * id + 2])
      const a = key(positions, id),
        b = key(positions, triangle[(k + 1) % 3])
      const edge = [a, b].sort().join('/')
      edges.set(edge, (edges.get(edge) ?? 0) + (a < b ? 1 : -1))
    }
  }
  assert.ok([...edges.values()].every((balance) => balance === 0))
  const z = [...facets.values()]
  assert.equal(z.filter((v) => v > 0).length, 33)
  assert.equal(z.filter((v) => v < 0).length, 24)
  assert.equal(z.filter((v) => v === 0).length, 64)
})
