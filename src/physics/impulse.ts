import { Quaternion, Vector3 } from 'three'

type Body = {
  invMass: number
  invInertia: Vector3
  position: Vector3
  velocity: Vector3
  spin: Vector3
  inverse: Quaternion
  orientation: Quaternion
  radius: number
}

// Apply the diagonal inverse inertia tensor in the body's principal frame.
function torque(body: Body, moment: Vector3) {
  return moment
    .clone()
    .applyQuaternion(body.inverse)
    .multiply(body.invInertia)
    .applyQuaternion(body.orientation)
}

export function constraint(
  a: Body,
  b: Body,
  point: Vector3,
  n: Vector3,
  mu: number,
  restitution: number,
  threshold: number,
) {
  const ra = a.radius ? n.clone().multiplyScalar(-a.radius) : point.clone().sub(a.position)
  const rb = b.radius ? n.clone().multiplyScalar(b.radius) : point.clone().sub(b.position)
  function row(axis: Vector3) {
    const crossA = new Vector3().crossVectors(ra, axis),
      crossB = new Vector3().crossVectors(rb, axis)
    const spinA = torque(a, crossA),
      spinB = torque(b, crossB)
    const mass = 1 / (a.invMass + b.invMass + crossA.dot(spinA) + crossB.dot(spinB))
    const speed = () =>
      a.velocity.dot(axis) - b.velocity.dot(axis) + a.spin.dot(crossA) - b.spin.dot(crossB)
    let total = 0
    return {
      speed,
      predict: (target = 0) => total + (target - speed()) * mass,
      apply(next: number) {
        const change = next - total
        total = next
        a.velocity.addScaledVector(axis, change * a.invMass)
        b.velocity.addScaledVector(axis, -change * b.invMass)
        a.spin.addScaledVector(spinA, change)
        b.spin.addScaledVector(spinB, -change)
        return Math.abs(change)
      },
    }
  }
  const normal = row(n)
  const approach = normal.speed()
  const target = approach < -threshold ? -restitution * approach : 0
  const tangent = new Vector3()
    .crossVectors(Math.abs(n.x) < 0.8 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0), n)
    .normalize()
  const u = row(tangent),
    v = row(new Vector3().crossVectors(n, tangent))
  // Accumulated impulses can decrease when another contact takes the load.
  return (friction = true) => {
    const load = Math.max(0, normal.predict(target))
    const delta = normal.apply(load)
    if (!mu || !friction) return delta
    const x = u.predict(),
      y = v.predict()
    const length = Math.hypot(x, y)
    const scale = length > 0 ? Math.min(1, (load * mu) / length) : 0
    return Math.max(delta, u.apply(x * scale), v.apply(y * scale))
  }
}
