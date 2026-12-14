import test from 'node:test'
import assert from 'node:assert/strict'
import { Quaternion, Vector3 } from 'three'
import { constraint } from '../src/physics/impulse.js'

// Exercise the exact-real obligations in verification/contact.py against
// the native floating-point impulse code, including its resting threshold.
test('central impacts conserve momentum, match restitution and never add energy', () => {
  function sphere(m: number, v: number) {
    return {
      invMass: 1 / m,
      invInertia: new Vector3().setScalar(2.5 / m),
      radius: 1,
      position: new Vector3(),
      velocity: new Vector3(v, 0, 0),
      spin: new Vector3(),
      inverse: new Quaternion(),
      orientation: new Quaternion(),
    }
  }
  const masses = [0.125, 1, 7, 100]
  for (const ma of masses)
    for (const mb of masses)
      for (const va of [-32, -1, 0, 3])
        for (const vb of [-1, 1, 8])
          for (const e of [0, 0.25, 0.75, 1]) {
            const a = sphere(ma, va),
              b = sphere(mb, vb)
            const resolve = constraint(a, b, new Vector3(), new Vector3(1, 0, 0), 0, e, 1)
            resolve()
            const x = a.velocity.x,
              y = b.velocity.x
            const speed = va - vb
            const expected = speed >= 0 ? speed : speed < -1 ? -e * speed : 0
            assert.ok(Math.abs(x - y - expected) < 1e-11)
            assert.ok(Math.abs(ma * x + mb * y - (ma * va + mb * vb)) < 1e-10)
            assert.ok(ma * x * x + mb * y * y <= ma * va * va + mb * vb * vb + 1e-9)
            assert.ok(resolve() < 1e-10)
          }
})
