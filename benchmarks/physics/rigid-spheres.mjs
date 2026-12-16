// Compare against an optional trusted previous studio checkout. Time only
// dispatch and contact queries. Input generation and verification are untimed.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Line3, Quaternion, Vector3 } from 'three'
import * as current from '../../src/physics/sphere-contact.ts'
const old = process.argv[2]
  ? await import(pathToFileURL(resolve(process.argv[2], 'src/physics/sphere-contact.ts')).href)
  : undefined
let seed = 1227
const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
const v = () => new Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5)
const cases = []
let hits = 0,
  centered = 0,
  interior = 0
for (let i = 0; i < 6000; i++) {
  const shape = ['sphere', 'box', 'cylinder'][i % 3]
  const orientation = new Quaternion().setFromAxisAngle(v().normalize(), rand() * Math.PI * 2)
  const position = v()
  const body = {
    position,
    orientation,
    inverse: orientation.clone().invert(),
    radius: shape === 'sphere' ? 1 : 0,
    instance: { half: v().addScalar(1), config: { shape } },
  }
  const start = i % 11 === 0 ? position.clone() : v().multiplyScalar(4),
    end = i % 13 === 0 ? start.clone() : v().multiplyScalar(4)
  const r = i % 7 === 0 ? 0 : rand() * 0.5,
    tip = i % 5 === 0 ? 0 : rand() * 0.25
  const single = [start, r, body]
  const link = [start, end, r, tip, body, [36, 48, 52][Math.floor(i / 3) % 3]]
  const hit = current.sphereContact(...single)
  const contact = current.taperedContact(...link)
  if (old) {
    assert.deepEqual(hit, old.sphereContact(...single))
    assert.deepEqual(contact, old.taperedContact(...link))
  }
  if (shape === 'sphere' && r === tip) {
    const axis = new Line3(start, end)
    const expected = start.equals(end) ? 0 : axis.closestPointToPointParameter(position, true)
    const distance = axis.at(expected, new Vector3()).distanceTo(position)
    assert.ok(Math.abs(contact.t - expected) < 1e-12)
    assert.ok(Math.abs(contact.overlap - (body.radius + r - distance)) < 1e-12)
    // Iterative search used to count these exact endpoint contacts as interior.
    if (!start.equals(end) && start.equals(position)) {
      assert.ok(contact.t === 0)
      centered++
    }
  }
  if (hit) hits++
  if (contact.t > 0 && contact.t < 1) interior++
  assert.ok(Math.abs(contact.n.length() - 1) < 1e-12)
  for (const [point, radius] of [
    [start, r],
    [end, tip],
  ]) {
    assert.ok(contact.overlap + 1e-9 >= current.sphereContact(point, radius, body, Infinity).overlap)
  }
  cases.push({ single, link })
}
assert.deepEqual({ hits, interior, centered }, { hits: 1609, interior: 4232, centered: 5 })
console.log(JSON.stringify({ queries: cases.length, hits, interior }))
const implementations = old
  ? [
      ['previous', old],
      ['current', current],
    ]
  : [['current', current]]
for (const kind of ['single', 'link']) {
  const times = implementations.map(() => [])
  for (let round = 0; round < 15; round++) {
    for (let k = 0; k < implementations.length; k++) {
      const i = (round + k) % implementations.length
      const api = implementations[i][1]
      let sum = 0
      const begin = performance.now()
      if (kind === 'single') {
        for (const { single } of cases) if (api.sphereContact(...single)) sum++
      } else {
        for (const { link } of cases) {
          const { t } = api.taperedContact(...link)
          if (t > 0 && t < 1) sum++
        }
      }
      const elapsed = performance.now() - begin
      assert.equal(sum, kind === 'single' ? hits : interior)
      if (round >= 4) times[i].push(elapsed)
    }
  }
  for (const [i, [implementation]] of implementations.entries())
    console.log(JSON.stringify({ kind, implementation, medianMs: times[i].sort((a, b) => a - b)[5] }))
}
