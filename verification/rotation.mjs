// Check the chord error bounds against independently sampled free poses.
// Use the runtime integrator at each time, without chaining short steps.
import assert from 'node:assert/strict'
import { Matrix3, Quaternion, Vector3 } from 'three'
import { advance } from '../src/physics/native.ts'
import { rotationBounds } from '../src/physics/arc-crossing.ts'
import { massProperties } from '../src/physics/impulse.ts'

let seed = 82461
const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296
const vector = () => new Vector3(random() - 0.5, random() - 0.5, random() - 0.5)
const dt = 1 / 120
const paths = 4096
let maxSpeedRatio = 0,
  maxChordRatio = 0
for (let i = 0; i < paths; i++) {
  const orientation = new Quaternion(...vector().toArray(), random() - 0.5).normalize()
  const half = vector().addScalar(0.6)
  const b = {
    ...massProperties({ type: 'dynamic', mass: 1, shape: i % 2 ? 'box' : 'cylinder' }, half),
    position: new Vector3(),
    velocity: new Vector3(),
    acceleration: new Vector3(),
    orientation,
    inverse: orientation.clone().invert(),
    spin: vector().multiplyScalar(i % 13 ? 80 : 1200),
    moment: i % 3 ? vector().multiplyScalar(1200) : undefined,
  }
  if (i % 4 === 0) {
    // Two offset masses on opposite sides add the parallel-axis term.
    const { x, y, z } = vector()
    b.tensor = new Matrix3().set(
      1 / b.invInertia.x + y * y + z * z,
      -x * y,
      -x * z,
      -x * y,
      1 / b.invInertia.y + x * x + z * z,
      -y * z,
      -x * z,
      -y * z,
      1 / b.invInertia.z + x * x + y * y,
    )
    b.inverseTensor = b.tensor.clone().invert()
  }
  const { speed, curvature } = rotationBounds(b, dt)
  const point = vector().normalize()
  function sample(t) {
    const copy = {
      ...b,
      orientation: orientation.clone(),
      inverse: b.inverse.clone(),
      spin: b.spin.clone(),
      travel: new Vector3(),
    }
    advance(copy, t * dt)
    return point.clone().applyQuaternion(copy.orientation)
  }
  const count = 16
  let left = sample(0)
  for (let j = 1; j <= count; j++) {
    const right = sample(j / count),
      mid = sample((j - 0.5) / count)
    const distance = left.distanceTo(right)
    const error = left.lerp(right, 0.5).distanceTo(mid)
    assert.ok(distance <= speed / count + 1e-12, 'Speed bound on path ' + i)
    assert.ok(error <= curvature / (8 * count ** 2) + 1e-12, 'Chord bound on path ' + i)
    maxSpeedRatio = Math.max(maxSpeedRatio, (distance * count) / speed)
    maxChordRatio = Math.max(maxChordRatio, (error * 8 * count ** 2) / curvature)
    left = right
  }
}
console.log(JSON.stringify({ paths, intervals: paths * 16, maxSpeedRatio, maxChordRatio }))
