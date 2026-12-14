import { Vector3 } from 'three'
import { axesOf, planeCuts, clip, corners, type Shape, type Manifold } from './contact.js'

type Frame = { center: Vector3; axes: Vector3[]; half: Vector3 }

// Leave rounding room for a 1e-8 gap after subtracting the projected radii.
const tolerance = 2e-8

function frame(box: Shape, center: Vector3): Frame {
  const axes = axesOf(box.orientation)
  return { center, axes, half: box.instance.half }
}

function radius({ axes, half }: Frame, n: Vector3) {
  return (
    half.x * Math.abs(axes[0].dot(n)) +
    half.y * Math.abs(axes[1].dot(n)) +
    half.z * Math.abs(axes[2].dot(n))
  )
}

// Center of the supporting edge parallel to axes[along].
function edge(box: Frame, along: number, direction: Vector3) {
  const p = box.center.clone()
  for (let i = 0; i < 3; i++) {
    if (i === along) continue
    const axis = box.axes[i]
    p.addScaledVector(axis, (axis.dot(direction) < 0 ? -1 : 1) * box.half.getComponent(i))
  }
  return p
}

function edgeContact(a: Frame, b: Frame, i: number, j: number, n: Vector3) {
  const p = edge(a, i, n.clone().negate())
  const q = edge(b, j, n)
  const u = a.axes[i],
    v = b.axes[j]
  const h = a.half.getComponent(i),
    k = b.half.getComponent(j)
  const d = q.clone().sub(p)
  // Solve on the infinite lines using the cross product to avoid cancellation
  // in 1 - dot(u,v)^2. Clamp to the segments and reproject at an endpoint.
  const cross = u.clone().cross(v)
  const s = d.clone().cross(v).dot(cross) / cross.lengthSq()
  const uv = u.dot(v)
  const t = Math.max(-k, Math.min(k, uv * Math.max(-h, Math.min(h, s)) - d.dot(v)))
  const closest = Math.max(-h, Math.min(h, d.dot(u) + uv * t))
  return p.addScaledVector(u, closest).lerp(q.addScaledVector(v, t), 0.5)
}

function faceContacts(ref: Frame, inc: Frame, index: number, outward: Vector3, gap: number) {
  let face = 0
  for (let i = 1; i < 3; i++) {
    if (Math.abs(inc.axes[i].dot(outward)) > Math.abs(inc.axes[face].dot(outward))) face = i
  }
  const center = inc.center
    .clone()
    .addScaledVector(
      inc.axes[face],
      (inc.axes[face].dot(outward) > 0 ? -1 : 1) * inc.half.getComponent(face),
    )
  const i = (face + 1) % 3,
    j = (face + 2) % 3
  const u = inc.axes[i].clone().multiplyScalar(inc.half.getComponent(i))
  const v = inc.axes[j].clone().multiplyScalar(inc.half.getComponent(j))
  let polygon = corners(center, u, v)
  for (let k = 0; k < 3; k++) {
    if (k === index) continue
    const half = ref.half.getComponent(k)
    const offset = ref.center.dot(ref.axes[k])
    polygon = clip(polygon, ref.axes[k], half + offset, tolerance)
    polygon = clip(polygon, ref.axes[k].clone().negate(), half - offset, tolerance)
  }
  const depth = (p: Vector3) => ref.half.getComponent(index) - p.clone().sub(ref.center).dot(outward)
  const contacts = polygon.filter((p) => depth(p) >= -gap)
  if (contacts.length) return contacts

  // A tolerance-only corner contact can miss a clipping plane by roundoff.
  // Keep the deepest clipped point, or clamp the incident support corner
  // to the reference rectangle if the polygon vanished altogether.
  if (polygon.length) return [polygon.reduce((a, b) => (depth(a) >= depth(b) ? a : b))]
  const corner = center
    .addScaledVector(u, u.dot(outward) > 0 ? -1 : 1)
    .addScaledVector(v, v.dot(outward) > 0 ? -1 : 1)
    .sub(ref.center)
  const p = ref.center.clone()
  for (let k = 0; k < 3; k++) {
    if (k === index) continue
    const h = ref.half.getComponent(k)
    p.addScaledVector(ref.axes[k], Math.max(-h, Math.min(h, corner.dot(ref.axes[k]))))
  }
  return [p]
}

export function boxContact(
  a: Shape,
  b: Shape,
  includePoints = true,
  supportGap = 0,
): Manifold | undefined {
  // Keep all projections relative to B until the final world-space conversion.
  const delta = a.position.clone().sub(b.position)
  const A = frame(a, delta),
    B = frame(b, new Vector3())
  const n = new Vector3()
  // Prefer nearly coplanar face patches over isolated edge contacts to keep
  // resting stacks stable. All 15 separation tests still use strict tolerance.
  const margin = Math.max(
    tolerance,
    0.006 * Math.min(A.half.x, A.half.y, A.half.z, B.half.x, B.half.y, B.half.z),
  )
  let overlap = Infinity,
    ai = -1,
    bi = -1
  function test(axis: Vector3, i: number, j: number) {
    const offset = delta.dot(axis)
    const depth = radius(A, axis) + radius(B, axis) - Math.abs(offset)
    if (depth < -tolerance) return false
    // Test faces first and keep the first feature on numerical ties.
    if (depth < overlap - (i >= 0 && j >= 0 ? margin : tolerance)) {
      overlap = depth
      n.copy(axis).multiplyScalar(offset < 0 ? -1 : 1)
      ai = i
      bi = j
    }
    return true
  }
  if (!testAxes(A, B, test)) return

  if (!includePoints) return { n, overlap, points: [] }
  // Face preference alone must not load a separated corner. Under
  // gravity a stack may need predictive support across a small gap.
  const gap = Math.max(tolerance, Math.min(margin, supportGap))
  const candidates =
    ai < 0
      ? faceContacts(B, A, bi, n, gap)
      : bi < 0
        ? faceContacts(A, B, ai, n.clone().negate(), gap)
        : [edgeContact(A, B, ai, bi, n)]
  const mid = radius(B, n) - overlap * 0.5
  const points: Vector3[] = []
  for (const p of candidates) {
    p.addScaledVector(n, mid - p.dot(n))
    if (!points.some((q) => q.distanceToSquared(p) <= tolerance * tolerance)) points.push(p)
  }
  for (const p of points) p.add(b.position)
  return { n, overlap, points }
}

function testAxes(A: Frame, B: Frame, test: (axis: Vector3, i: number, j: number) => boolean) {
  for (let i = 0; i < 3; i++) if (!test(A.axes[i], i, -1)) return false
  for (let j = 0; j < 3; j++) if (!test(B.axes[j], -1, j)) return false
  const cross = new Vector3()
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      cross.crossVectors(A.axes[i], B.axes[j])
      if (cross.lengthSq() > 1e-24 && !test(cross.normalize(), i, j)) return false
    }
  }

  return true
}

// With constant orientations the 15 separating axes are fixed. The first
// overlap must occur on a boundary of at least one projected interval.
export function boxPairEntry(a: Shape, b: Shape, v: Vector3, curve: Vector3) {
  const delta = a.position.clone().sub(b.position)
  const A = frame(a, delta),
    B = frame(b, new Vector3())
  const cuts: number[] = []
  const constraints: { p: number; speed: number; accel: number; extent: number }[] = []
  let startInside = true,
    endInside = true
  const possible = testAxes(A, B, (axis) => {
    const p = delta.dot(axis),
      speed = v.dot(axis),
      accel = curve.dot(axis)
    const extent = radius(A, axis) + radius(B, axis)
    if (Math.abs(p) > extent + Math.abs(speed) + Math.abs(accel) + tolerance) return false
    if (Math.abs(p) > extent + tolerance) startInside = false
    if (Math.abs(p + speed + accel) > extent + tolerance) endInside = false
    planeCuts(cuts, p - extent, speed, accel)
    planeCuts(cuts, p + extent, speed, accel)
    constraints.push({ p, speed, accel, extent })
    return true
  })
  if (!possible || startInside || endInside) return
  cuts.sort((x, y) => x - y)
  return cuts.find((t) =>
    constraints.every(
      ({ p, speed, accel, extent }) => Math.abs(p + t * (speed + t * accel)) <= extent + tolerance / 2,
    ),
  )
}
