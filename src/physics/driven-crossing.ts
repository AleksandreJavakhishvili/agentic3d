import { Vector3 } from 'three'
import type { Body } from './native.js'
import { sphereContact } from './sphere-contact.js'

// A dynamic sphere against a driven primitive, or a driven sphere
// against a translating primitive. Orient every normal toward the ball.
export function drivenSphereEntry(
  moving: Body,
  driven: Body,
  velocity: Vector3,
  curve: Vector3,
  angle: number,
  at: (u: number) => Body,
) {
  const ballMoves = !!moving.radius
  const radius = ballMoves ? moving.radius : driven.radius
  const sample = (t: number) => {
    const obstacle = at(t)
    const position = moving.position
      .clone()
      .addScaledVector(velocity, t)
      .addScaledVector(curve, t * t)
    const solid = ballMoves ? obstacle : moving
    const ball = ballMoves ? position : obstacle.position
    const center = ballMoves ? obstacle.position : position
    const { n, overlap } = sphereContact(ball, radius, { ...solid, position: center }, Infinity)!
    return { t, n, gap: -overlap, delta: ball.clone().sub(center), solid }
  }
  type Sample = ReturnType<typeof sample>
  function separation(s: Sample, n: Vector3) {
    const { solid, delta } = s
    const d = delta.dot(n) - radius
    if (solid.radius) return d - solid.radius
    const local = n.clone().applyQuaternion(solid.inverse)
    const half = solid.instance.half
    return (
      d -
      (solid.cylinder
        ? Math.hypot(local.x, local.y) * Math.max(half.x, half.y) + Math.abs(local.z) * half.z
        : Math.abs(local.x) * half.x + Math.abs(local.y) * half.y + Math.abs(local.z) * half.z)
    )
  }
  const start = sample(0),
    end = sample(1)
  if (start.gap <= 1e-8 || end.gap <= 1e-8) return
  // A point on the rotating solid has normalized acceleration at most
  // angle² times its pivot radius. The dynamic center contributes 2a.
  // For any fixed direction the scalar chord error is bounded by M h²/8.
  const reach = driven.instance.center.length() + (driven.radius ? 0 : driven.bound)
  const curvature = (2 * curve.length() + angle * angle * reach) / 8
  let remaining = 4096
  function first(left: Sample, right: Sample, depth: number): number | undefined {
    const width = right.t - left.t
    const error = curvature * width * width + 1e-13
    if (left.gap > error && separation(right, left.n) > error) return
    if (right.gap > error && separation(left, right.n) > error) return
    if (depth === 48) return right.gap <= 1e-9 ? right.t : undefined
    if (--remaining < 0) throw Error('Driven crossing did not converge. Reduce dt or increase substeps.')
    const mid = sample((left.t + right.t) / 2)
    if (mid.gap > 0 && Math.min(separation(left, mid.n), separation(right, mid.n)) > error) return
    return first(left, mid, depth + 1) ?? first(mid, right, depth + 1)
  }
  return first(start, end, 0)
}
