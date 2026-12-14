import { Vector3 } from 'three'
import { sweptAxes, clip, spread, prismSupport, type Manifold, type Shape } from './contact.js'

function cylinder(body: Shape) {
  const { x, y, z } = body.instance.half
  return {
    axis: new Vector3(0, 0, 1).applyQuaternion(body.orientation),
    radius: Math.max(x, y),
    height: z,
  }
}
type Cylinder = ReturnType<typeof cylinder>
const eps = 2e-8

// Both the sweep and the discrete manifold must choose the same model.
export const parallelLimit = 1e-8
export function skewDirection(first: Vector3, second: Vector3) {
  const cross = first.clone().cross(second)
  return cross.lengthSq() < parallelLimit ** 2 ? undefined : cross.normalize()
}

// Parallel axes reduce the collision to a pair of discs and two axial intervals.
// Keep the actual overlap footprint, including the lens between offset caps.
function parallel(a: Cylinder, b: Cylinder, d: Vector3): Manifold | undefined {
  const z = b.axis,
    axial = d.dot(z)
  const cap = a.height + b.height - Math.abs(axial)
  if (cap < -eps) return
  const radial = d.clone().addScaledVector(z, -axial)
  const dist = radial.length()
  const side = a.radius + b.radius - dist
  if (side < -eps) return
  const u =
    dist > eps
      ? radial.divideScalar(dist)
      : new Vector3(Math.abs(z.x) < 0.8 ? 1 : 0, Math.abs(z.x) < 0.8 ? 0 : 1, 0).cross(z).normalize()
  if (side < cap) {
    const bottom = Math.max(-b.height, axial - a.height)
    const top = Math.min(b.height, axial + a.height)
    const p = u.clone().multiplyScalar(b.radius - side / 2)
    const points = [p.clone().addScaledVector(z, bottom)]
    if (top - bottom > eps) points.push(p.addScaledVector(z, top))
    return { n: u, overlap: side, points }
  }
  const n = z.clone().multiplyScalar(axial < 0 ? -1 : 1)
  const origin = n.clone().multiplyScalar(b.height - cap / 2)
  const lo = Math.max(-b.radius, dist - a.radius),
    hi = Math.min(b.radius, dist + a.radius)
  const points = [origin.clone().addScaledVector(u, lo)]
  if (hi - lo > eps) {
    points.push(origin.clone().addScaledVector(u, hi))
    // If one disc contains the other, use its diameter instead of a chord.
    const x =
      dist <= Math.abs(a.radius - b.radius) || dist < eps
        ? a.radius < b.radius
          ? dist
          : 0
        : (b.radius * b.radius - a.radius * a.radius + dist * dist) / (2 * dist)
    const length = Math.sqrt(
      Math.max(0, Math.min(b.radius ** 2 - x * x, a.radius ** 2 - (x - dist) ** 2)),
    )
    const v = z.clone().cross(u)
    for (const sign of [-1, 1])
      points.push(
        origin
          .clone()
          .addScaledVector(u, x)
          .addScaledVector(v, length * sign),
      )
  }
  return { n, overlap: cap, points }
}

// Inscribed prisms for skew rims. Phase follows the common perpendicular,
// independent of spin about either cylinder's own axis.
const sides = 64
const step = (Math.PI * 2) / sides
const samples = Array.from({ length: sides }, (_, i) => [Math.cos(i * step), Math.sin(i * step)])
function prism({ axis, radius, height }: Cylinder, u: Vector3) {
  const v = axis.clone().cross(u).normalize()
  const rim = samples.map(([c, s]) => u.clone().multiplyScalar(c).addScaledVector(v, s))
  const faces = rim.slice(0, sides / 2).map((p, i) =>
    p
      .clone()
      .add(rim[i + 1])
      .normalize(),
  )
  const edges = [axis, ...faces.map((n) => axis.clone().cross(n))]
  const limit = radius * Math.cos(step / 2)
  function reach(n: Vector3) {
    const x = n.dot(u),
      y = n.dot(v),
      angle = Math.atan2(y, x)
    return (
      height * Math.abs(n.dot(axis)) +
      radius * Math.hypot(x, y) * Math.cos(angle - step * Math.round(angle / step))
    )
  }
  return { faces, edges, reach, axis, height, rim, radius, limit }
}

type Prism = ReturnType<typeof prism>
function testAxes(A: Prism, B: Prism, u: Vector3, test: (dir: Vector3) => boolean) {
  if (!test(A.axis) || !test(B.axis) || !test(u)) return false
  for (const body of [A, B]) for (const face of body.faces) if (!test(face)) return false
  const cross = new Vector3()
  for (const x of A.edges)
    for (const y of B.edges) {
      cross.crossVectors(x, y)
      if (cross.lengthSq() > 1e-22 && !test(cross.normalize())) return false
    }
  return true
}

// Use the same separating axes and rim phase as the impulse manifold.
// Keep the raw cross product to bound how fast that phase can change.
export function cylinderGap(first: Shape, second: Shape) {
  const a = cylinder(first),
    b = cylinder(second)
  const delta = first.position.clone().sub(second.position)
  const cross = a.axis.clone().cross(b.axis)
  const u = skewDirection(a.axis, b.axis)
  if (!u) {
    const z = delta.dot(b.axis)
    const radial = delta.addScaledVector(b.axis, -z)
    const cap = Math.abs(z) - a.height - b.height
    const side = radial.length() - a.radius - b.radius
    const n = side > cap ? radial.normalize() : b.axis.clone().multiplyScalar(z < 0 ? -1 : 1)
    return {
      n,
      gap: Math.max(side, cap),
      cross,
      support: (dir: Vector3) =>
        (a.height + b.height) * Math.abs(dir.dot(b.axis)) +
        (a.radius + b.radius) * dir.clone().cross(b.axis).length(),
    }
  }
  const A = prism(a, u),
    B = prism(b, u)
  const support = (dir: Vector3) => A.reach(dir) + B.reach(dir)
  let gap = -Infinity
  const n = new Vector3()
  testAxes(A, B, u, (dir) => {
    const projection = delta.dot(dir)
    const distance = Math.abs(projection) - support(dir)
    if (distance > gap) {
      gap = distance
      n.copy(dir).multiplyScalar(projection < 0 ? -1 : 1)
    }
    return true
  })
  return { n, gap, cross, support }
}

// Bounds on a pair's changing prism basis. Work in interval-local time,
// so each derivative already contains a factor of the interval width.
export function rimError(
  left: Vector3,
  right: Vector3,
  width: number,
  speed: number,
  curvature: number,
  radius: number,
) {
  const s = width * speed
  const k = width * width * curvature
  // c = axisA × axisB. Distances to its chord are at most M/8.
  const M = k + s * s
  const chord = right.clone().sub(left)
  const length = chord.length()
  if (Math.max(left.length(), right.length()) + M / 8 < parallelLimit) return (radius * k) / 8
  const closest = length ? Math.max(0, Math.min(1, -left.dot(chord) / length ** 2)) : 0
  const lower = left.clone().addScaledVector(chord, closest).length() - M / 8
  if (lower < parallelLimit) return Infinity
  // u = c/|c|, v = axis × u. Bound c' by its average plus M/2.
  const relative = (length + M / 2) / lower
  // Only the component perpendicular to c turns u. For a chord
  // heading straight toward zero this can be much smaller than |c'|.
  const transverse = left.clone().cross(right).length() + (M * length) / 8
  const u1 = Math.min(relative, (transverse / lower + M / 2) / lower)
  const u2 = M / lower + 2 * relative * u1 + u1 * u1
  const v2 = k + 2 * s * u1 + u2
  return (radius * (u2 + v2)) / 8
}

// Use the same spin-independent rim phase and axes as the contact solver.
export function skewCylinderEntry(
  first: Shape,
  second: Shape,
  delta: Vector3,
  v: Vector3,
  curve: Vector3,
  u: Vector3,
  entry = false,
) {
  const a = cylinder(first),
    b = cylinder(second)
  if (!v.lengthSq() && !curve.lengthSq()) return
  if (Math.abs(delta.dot(u)) > a.radius + b.radius + Math.abs(v.dot(u)) + Math.abs(curve.dot(u)) + eps)
    return
  const A = prism(a, u),
    B = prism(b, u)
  return sweptAxes(
    delta,
    v,
    curve,
    eps,
    (test) => testAxes(A, B, u, (axis) => test(axis, A.reach(axis) + B.reach(axis))),
    entry,
  )
}

function skew(a: Cylinder, b: Cylinder, d: Vector3, u: Vector3): Manifold | undefined {
  if (Math.abs(d.dot(u)) > a.radius + b.radius + eps) return
  const A = prism(a, u),
    B = prism(b, u)
  const n = new Vector3()
  let depth = Infinity
  function test(dir: Vector3) {
    const offset = d.dot(dir)
    const amount = A.reach(dir) + B.reach(dir) - Math.abs(offset)
    if (amount < -eps) return false
    if (amount < depth - eps) {
      depth = amount
      n.copy(dir).multiplyScalar(offset < 0 ? -1 : 1)
    }
    return true
  }
  if (!testAxes(A, B, u, test)) return
  // Clip B's supporting feature to A after the separating translation.
  const moved = d.clone().addScaledVector(n, depth)
  let poly = prismSupport(B.rim, B.axis, B.radius, B.height, n, eps)
  for (const face of [A.axis, ...A.faces]) {
    const limit = (face === A.axis ? A.height : A.limit) + eps * 4
    const offset = moved.dot(face)
    poly = clip(poly, face, limit + offset)
    poly = clip(poly, face.clone().negate(), limit - offset)
    if (!poly.length) return
  }
  return {
    n,
    overlap: depth,
    points: spread(poly, eps * 16).map((p) => p.addScaledVector(n, -depth / 2)),
  }
}

export function cylinderPair(first: Shape, second: Shape) {
  const a = cylinder(first),
    b = cylinder(second)
  const delta = first.position.clone().sub(second.position)
  const u = skewDirection(a.axis, b.axis)
  const hit = u ? skew(a, b, delta, u) : parallel(a, b, delta)
  if (hit) for (const p of hit.points) p.add(second.position)
  return hit
}
