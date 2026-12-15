import { Vector3 } from 'three'
import { rigidCrossings } from '../src/physics/rigid-crossing.ts'

// The fixture specifies moving center minus fixed center as p + vt + at².
// A one-second world step takes physical acceleration, hence the factor two.
export function pairSweep(fixed, moving, p, v, a) {
  function body(shape, dynamic) {
    return {
      ...shape,
      enabled: true,
      groups: 65537,
      radius: 0,
      bound: shape.instance.half.length(),
      invMass: Number(dynamic),
      spin: new Vector3(),
      velocity: v,
      acceleration: a.clone().multiplyScalar(2),
      position: dynamic ? p : new Vector3(),
      instance: {
        ...shape.instance,
        owner: dynamic ? 'moving' : 'fixed',
        config: { type: dynamic ? 'dynamic' : 'fixed', ccd: dynamic },
      },
    }
  }
  const step = rigidCrossings([body(fixed, false)], [body(moving, true)], (b) => b)
  return step(1, (b) => b, false)?.fraction
}
