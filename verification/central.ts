import { Quaternion, Vector3 } from 'three'
import { constraint } from '../src/physics/impulse.js'

export function sphere(m: number, v: number) {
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
// Feed identical production observations to the numerical tests and proof generator.
export function* centralImpacts() {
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
            yield { ma, mb, va, vb, e, x, y, resolve }
          }
}
