import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { Vector3 } from 'three'
import { cutGeometry, cutSchema } from '../src/diamond/cuts.js'
import type { Geometry } from '../src/types.js'

const cuts = ['round', 'oval', 'pear', 'cushion', 'princess', 'emerald'] as const

test('strict cut defaults reproduce the original ring brilliant exactly', () => {
  assert.deepEqual(cutSchema.parse({}), {
    cut: 'round',
    tableRatio: 0.57,
    crownAngle: 34.5,
    pavilionAngle: 40.75,
  })
  // SHA-256 of JSON.stringify(ring({}).meshes.brilliant) before extraction.
  assert.equal(
    createHash('sha256')
      .update(JSON.stringify(cutGeometry({})))
      .digest('hex'),
    '80c4a0f788ac799ee6a9f9cc46797bbe20584be9e9bfa780e561e4a528902c91',
  )
  for (const input of [
    { cut: 'heart' },
    { size: 2 },
    { tableRatio: 0.529 },
    { tableRatio: 0.611 },
    { crownAngle: 27 },
    { crownAngle: 41 },
    { pavilionAngle: 37 },
    { pavilionAngle: 45 },
  ]) {
    assert.equal(cutSchema.safeParse(input).success, false)
  }
})

function checkMesh({ positions, normals, indices }: Geometry) {
  assert.ok(normals && normals.length === positions.length && positions.every(Number.isFinite))
  const points = Array.from({ length: positions.length / 3 }, (_, i) =>
    new Vector3().fromArray(positions, i * 3),
  )
  const key = (p: Vector3) =>
    p
      .toArray()
      .map((x) => Math.round(x * 1e6))
      .join(',')
  const edges = new Set<string>()
  assert.equal(indices.length % 3, 0)
  for (let i = 0; i < indices.length; i += 3) {
    const ids = indices.slice(i, i + 3)
    const [a, b, c] = ids.map((j) => points[j])
    const face = b.clone().sub(a).cross(c.clone().sub(a))
    assert.ok(face.dot(a) > 1e-10, `inward or collapsed triangle at ${i}`)
    face.normalize()
    for (const [k, j] of ids.entries()) {
      const n = new Vector3().fromArray(normals, 3 * j)
      assert.ok(Math.abs(n.length() - 1) < 1e-6 && n.dot(face) > 0.99999)
      const edge = key(points[j]) + '/' + key(points[ids[(k + 1) % 3]])
      assert.ok(!edges.has(edge), edge)
      edges.add(edge)
    }
  }
  for (const edge of edges) assert.ok(edges.has(edge.split('/').reverse().join('/')), edge)
  const z = Math.max(...points.map((p) => p.z))
  const table = points.filter((p) => p.z === z)
  const rim = points.filter((p) => Math.abs(p.z) < 0.022)
  assert.ok(z > 0.05 && Math.min(...points.map((p) => p.z)) < -0.1 && table.length >= 4)
  const span = (vertices: Vector3[]) => {
    const xy = [...new Map(vertices.map((p) => [key(p), p])).values()]
    let diameter = 0
    for (const a of xy)
      for (const b of xy) diameter = Math.max(diameter, Math.hypot(a.x - b.x, a.y - b.y))
    return diameter
  }
  assert.ok(Math.abs(span(rim) - 1) < 1e-6)
  return { span: span(table), height: z, depth: -Math.min(...points.map((p) => p.z)) }
}

for (const cut of cuts)
  test(`${cut} stays closed, outward and normalized across bounds`, () => {
    for (const tableRatio of [0.53, 0.61])
      for (const crownAngle of [28, 40])
        for (const pavilionAngle of [38, 44]) {
          const { span, height, depth } = checkMesh(
            cutGeometry({ cut, tableRatio, crownAngle, pavilionAngle }),
          )
          assert.ok(Math.abs(span - tableRatio) < 1e-6)
          const radius = (depth - 0.021) / Math.tan((pavilionAngle * Math.PI) / 180)
          const expected = 0.021 + radius * (1 - tableRatio) * Math.tan((crownAngle * Math.PI) / 180)
          assert.ok(Math.abs(height - expected) < 1e-6)
        }
  })

test('each cut has distinct optical faceting', () => {
  const counts = cuts.map((cut) => {
    const { normals } = cutGeometry({ cut })
    const facets = new Set<string>()
    for (let i = 0; i < normals!.length; i += 3)
      facets.add(
        normals!
          .slice(i, i + 3)
          .map((x) => Math.round(x * 1e5))
          .join(','),
      )
    return facets.size
  })
  assert.equal(counts[0], 121)
  assert.equal(new Set(counts).size, cuts.length)
})
