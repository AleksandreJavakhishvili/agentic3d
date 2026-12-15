// Optional argument is a trusted built studio checkout for differential checks.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Quaternion, Vector3 } from 'three'
import { seededRandom } from '../../src/random.ts'
import * as current from '../../src/physics/mesh-contact.ts'

const reference =
  process.argv[2] &&
  (await import(pathToFileURL(resolve(process.argv[2], 'src/physics/mesh-contact.ts')).href))
const random = seededRandom(457)
function frame(position) {
  const orientation = new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), random() * 3)
  return {
    position,
    orientation,
    inverse: orientation.clone().invert(),
    velocity: new Vector3(),
    spin: new Vector3(),
  }
}
const positions = [],
  indices = []
for (let y = 0; y <= 16; y++)
  for (let x = 0; x <= 16; x++) {
    const i = y * 17 + x
    positions.push(x, y, 0.1 * Math.sin(x + y))
    if (x * y) indices.push(i - 18, i - 17, i, i, i - 1, i - 18)
  }
const mesh = { ...frame(new Vector3(1, 2, 3)), instance: { contactMesh: { positions, indices } } }
const world = (v) => v.applyQuaternion(mesh.orientation)
const cases = Array.from({ length: 360 }, (_, i) => {
  const position = world(
    new Vector3(random() * 18 - 1, random() * 18 - 1, i % 4 ? random() * 1.5 : 0),
  ).add(mesh.position)
  const half = new Vector3(0.24, 0.21, 0.3)
  const radius = i < 240 ? 0.25 : 0
  const body = {
    ...frame(position),
    radius,
    instance: { half },
    cylinder: !radius && i % 2 === 0,
    bound: radius || half.length(),
  }
  return [
    body,
    world(new Vector3(random() - 0.5, random() - 0.5, -1.8)),
    world(new Vector3(0, 0, i % 2 ? random() : 0)),
  ]
})
function sample(api, mode, [body, v, a]) {
  if (mode === 'sweep') return api.meshEntry(mesh, body, v, a)
  const hit = api.meshContact(body, mesh)
  return hit && [hit.overlap, ...hit.n.toArray(), ...hit.points.flatMap((p) => p.toArray())]
}
for (const mode of ['nearest', 'sweep']) {
  let hits = 0,
    maxError = 0
  for (const c of cases) {
    const got = sample(current, mode, c)
    if (got !== undefined) hits++
    if (!reference) continue
    const expected = sample(reference, mode, c)
    assert.equal(got === undefined, expected === undefined)
    if (got === undefined) continue
    const values = [got].flat(),
      target = [expected].flat()
    assert.equal(values.length, target.length)
    values.forEach((x, i) => {
      maxError = Math.max(maxError, Math.abs(x - target[i]))
    })
  }
  assert.ok(maxError < 1e-10, String(maxError))
  for (const shape of ['sphere', 'box', 'cylinder']) {
    const inputs = cases.filter(
      ([body]) => (body.radius ? 'sphere' : body.cylinder ? 'cylinder' : 'box') === shape,
    )
    const collect = (api) => inputs.map((c) => sample(api, mode, c))
    const hosts = reference ? { current, reference } : { current }
    const samples = { current: [], reference: [] }
    for (let trial = 0; trial < 10; trial++) {
      const order = Object.entries(hosts)
      for (const [name, api] of trial % 2 ? order.reverse() : order) {
        const start = performance.now()
        for (let i = 0; i < 4; i++) collect(api)
        if (trial >= 3) samples[name].push((performance.now() - start) / 4)
      }
    }
    const median = (xs) => xs.sort((a, b) => a - b)[3]
    console.log({
      mode,
      cases: cases.length,
      hits,
      maxError: reference ? maxError : undefined,
      shape,
      batchSize: inputs.length,
      currentMs: median(samples.current),
      previousMs: median(samples.reference),
    })
  }
}
