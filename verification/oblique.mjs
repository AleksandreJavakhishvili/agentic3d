// Check that the ordinary impulse solver can consume the predicted
// contact. The independent hit/miss and first-time checks live in contact.py.
import assert from 'node:assert/strict'
import { arcEntry } from '../src/physics/arc-crossing.ts'
import { cylinderPair } from '../src/physics/cylinder-pair.ts'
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
function checkArcs(arcPaths, cylinders) {
  let arcEntries = 0,
    sampled = 0
  for (let i = 0; i < arcPaths; i++) {
    const first = shape(new Quaternion(), vector().addScalar(0.6))
    const second = shape(
      new Quaternion(...vector().toArray(), random() - 0.5).normalize(),
      new Vector3(1, 1, 1),
    )
    first.cylinder = cylinders
    second.cylinder = cylinders || i % 2 === 0
    const contact = cylinders ? cylinderPair : second.cylinder ? boxCylinder : boxContact
    const start = vector().multiplyScalar(5).setX(-4)
    const a = vector().multiplyScalar(3),
      v = vector().setX(8).sub(a)
    const axes = [vector().normalize(), vector().normalize()]
    const angles = [random() * 2, random() * 2]
    function at(body, t) {
      const k = body === first ? 0 : 1
      const rotation = new Quaternion()
        .setFromAxisAngle(axes[k], angles[k] * t)
        .multiply(body.orientation)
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
    const t = arcEntry(first, second, bound, at, angles[0] + angles[1], angles[0] ** 2 + angles[1] ** 2)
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
  assert.ok(sampled > 0)
  console.log(JSON.stringify({ cylinders, arcPaths, arcEntries, sampled }))
}
checkArcs(2000, false)
checkArcs(512, true)

// Independent cap-rim reference. A cylinder tilts around Y against a tall
// upright post on X. Both inscribed rims have vertices in the XZ plane.
// The support in X is r cos(theta) + h sin(theta) and its height stays
// within the post. Solve for the first angle without using contact samples.
const tiltPaths = 128
let tiltEntries = 0,
  maxTiltError = 0
for (let i = 0; i < tiltPaths; i++) {
  const r = 0.5 + random(),
    h = 0.5 + random()
  const peak = Math.atan2(h, r),
    reach = Math.hypot(r, h)
  const span = 0.03 + 0.3 * random()
  const time = 0.2 + 0.6 * random()
  const inset = span * (0.01 + 0.15 * random())
  const miss = i % 2 === 0
  const x = 1 + reach * (miss ? 2 - Math.cos(inset) : Math.cos(inset))
  const post = shape(new Quaternion(), new Vector3(1, 1, 3))
  post.cylinder = true
  post.position.x = x
  const at = (body, t) => {
    if (body === post) return post
    const pose = shape(
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), peak + (t - time) * span),
      new Vector3(r, r, h),
    )
    pose.cylinder = true
    return pose
  }
  const rotating = at(null, 0)
  const t = arcEntry(rotating, post, reach * span ** 2, at, span, span ** 2)
  if (miss) {
    assert.equal(t, undefined, 'False cap entry ' + i)
    continue
  }
  assert.ok(t !== undefined, 'Missed cap entry ' + i)
  const error = Math.abs(t - (time - inset / span))
  assert.ok(error < 1e-7, 'Incorrect cap entry ' + i + ' by ' + error)
  maxTiltError = Math.max(maxTiltError, error)
  tiltEntries++
}
console.log(JSON.stringify({ tiltPaths, tiltEntries, maxTiltError }))
