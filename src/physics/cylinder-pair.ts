import { Vector3 } from 'three'
import { clip, spread, prismSupport, type Manifold, type Shape } from './contact.js'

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
  if (!test(A.axis) || !test(B.axis) || !test(u)) return
  for (const body of [A, B]) for (const face of body.faces) if (!test(face)) return
  const cross = new Vector3()
  for (const x of A.edges)
    for (const y of B.edges) {
      cross.crossVectors(x, y)
      if (cross.lengthSq() > 1e-22 && !test(cross.normalize())) return
    }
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
  const cross = a.axis.clone().cross(b.axis)
  const hit = cross.lengthSq() < 1e-16 ? parallel(a, b, delta) : skew(a, b, delta, cross.normalize())
  if (hit) for (const p of hit.points) p.add(second.position)
  return hit
}
