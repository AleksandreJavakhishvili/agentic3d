// Check that the ordinary impulse solver can consume the predicted
// contact. The independent hit/miss and first-time checks live in contact.py.
import assert from 'node:assert/strict'
import { arcEntry } from '../src/physics/arc-crossing.ts'
import { boxContact } from '../src/physics/box-contact.ts'
import { Vector3, Quaternion } from 'three'
import { cylinderCrossing } from '../src/physics/cylinder-crossing.ts'
import { boxCylinder } from '../src/physics/box-cylinder.ts'

let seed = 54321
const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296
const vector = () => new Vector3(random() - 0.5, random() - 0.5, random() - 0.5)
const shape = (orientation, half) => ({
  orientation,
  inverse: orientation.clone().invert(),
  instance: { half },
  bound: half.length(),
  position: new Vector3(),
})
const cylinder = shape(new Quaternion(), new Vector3(1, 1, 1))
let entries = 0
const paths = 100000
for (let i = 0; i < paths; i++) {
  const box = shape(
    new Quaternion(...vector().toArray(), random() - 0.5).normalize(),
    vector().addScalar(0.55),
  )
  const p = vector().multiplyScalar(5).setX(-4),
    a = vector().multiplyScalar(6),
    v = vector().setX(8).sub(a)
  const t = cylinderCrossing(cylinder, box, p.clone(), v.clone(), a.clone())
  if (t === undefined) continue
  entries++
  assert.ok(t > 0 && t < 1, 'Invalid fraction on path ' + i)
  box.position
    .copy(p)
    .addScaledVector(v, t)
    .addScaledVector(a, t * t)
  assert.ok(boxCylinder(box, cylinder), 'Missing contact at entry on path ' + i)
}
assert.ok(entries > 0)
console.log(JSON.stringify({ paths, entries }))

// Two changing orientations. Sample the ordinary contact manifold along
// the path to catch missed intervals as well as unusable entry times.
const arcPaths = 2000
let arcEntries = 0,
  sampled = 0
for (let i = 0; i < arcPaths; i++) {
  const first = shape(new Quaternion(), vector().addScalar(0.6))
  const second = shape(
    new Quaternion(...vector().toArray(), random() - 0.5).normalize(),
    new Vector3(1, 1, 1),
  )
  second.cylinder = i % 2 === 0
  const contact = second.cylinder ? boxCylinder : boxContact
  const start = vector().multiplyScalar(5).setX(-4)
  const a = vector().multiplyScalar(3),
    v = vector().setX(8).sub(a)
  const axes = [vector().normalize(), vector().normalize()]
  const angles = [random() * 2, random() * 2]
  function at(body, t) {
    const k = body === first ? 0 : 1
    const rotation = new Quaternion().setFromAxisAngle(axes[k], angles[k] * t).multiply(body.orientation)
    const pose = shape(rotation, body.instance.half)
    pose.cylinder = body.cylinder
    if (!k)
      pose.position
        .copy(start)
        .addScaledVector(v, t)
        .addScaledVector(a, t * t)
    return pose
  }
  const bound =
    2 * a.length() +
    angles[0] ** 2 * first.instance.half.length() +
    angles[1] ** 2 * second.instance.half.length()
  const t = arcEntry(first, second, bound, at)
  const hit = (u) => contact(at(first, u), at(second, u))
  if (t !== undefined) {
    arcEntries++
    assert.ok(hit(t), 'Missing arc contact ' + i)
  }
  for (let k = 1; k < 64; k++) {
    if (!hit(k / 64)) continue
    sampled++
    assert.ok(t !== undefined && t <= k / 64 + 1e-7, 'Missed sampled arc contact ' + i)
    break
  }
}
console.log(JSON.stringify({ arcPaths, arcEntries, sampled }))
