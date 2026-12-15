import { Vector3 } from 'three'
import { axesOf, clip, corners } from './contact.js'
import type { Convex, CastContact } from './convex-cast.js'
import { exactSlabs, planeGap, integerNormal } from './box-cast.js'
import { scaledIntegers } from './dyadic.js'

type Box = NonNullable<Convex['box']>
const abs = (x: bigint) => (x < 0n ? -x : x)
const dot = (a: bigint[], b: bigint[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

// The six fitted edge directions generate the difference of the boxes.
// For a miss certificate add motion as a seventh generator, so even a
// plane parallel to travel can separate the entire swept volume.
function projections(
  p: Vector3,
  q: Vector3,
  v: Vector3,
  range: number,
  edges: Vector3[],
  half: number[],
  swept: boolean,
) {
  const { ints, shift } = scaledIntegers([
    ...p,
    ...q,
    ...v,
    range,
    ...half,
    ...edges.flatMap((e) => e.toArray()),
  ])
  const scale = 1n << BigInt(shift)
  const offset = [0, 1, 2].map((i) => ints[i] - ints[i + 3])
  const velocity = ints.slice(6, 9)
  const basis = edges.map((_, i) => ints.slice(16 + 3 * i, 19 + 3 * i))
  if (swept) basis.push(velocity)
  const normals: bigint[][] = [],
    delta: bigint[] = [],
    rate: bigint[] = [],
    radius: bigint[] = []
  for (const [i, [x, y, z]] of basis.entries()) {
    for (let j = 0; j < i; j++) {
      const [a, b, c] = basis[j]
      const n = [y * c - z * b, z * a - x * c, x * b - y * a]
      if (n.every((t) => !t)) continue
      normals.push(n)
      delta.push(dot(n, offset) * scale)
      rate.push(dot(n, velocity) * scale)
      radius.push(half.reduce((r, _, k) => r + abs(dot(n, basis[k])) * ints[10 + k], 0n))
    }
  }
  return { normals, delta, rate, radius, limit: ints[9], shift, scale }
}

export function orientedSeparation(p: Vector3, a: Box, v: Vector3, q: Vector3, b: Box, range: number) {
  const g = projections(
    p,
    q,
    v,
    range,
    [...axesOf(a.rotation), ...axesOf(b.rotation)],
    [...a.half, ...b.half],
    true,
  )
  for (const [i, n] of g.normals.entries()) {
    const sign = g.delta[i] < 0n ? -1n : 1n
    const travel = sign * g.rate[i]
    const gap = (abs(g.delta[i]) - g.radius[i]) * g.scale + (travel < 0n ? travel * g.limit : 0n)
    if (gap > 0n) {
      const result = planeGap(n, sign, gap, abs(n[0]) + abs(n[1]) + abs(n[2]), 3 * g.shift)
      if (result) return result
    }
  }
  return null
}

function exactEntry(
  p: Vector3,
  q: Vector3,
  v: Vector3,
  range: number,
  edges: Vector3[],
  half: number[],
) {
  const g = projections(p, q, v, range, edges, half, false)
  const hit = exactSlabs(g)
  if (!hit) return null
  if (hit.face < 0) return { distance: 0, normal: null }
  const n = g.normals[hit.face]
  const normal = integerNormal(n, g.rate[hit.face] > 0n ? -1n : 1n)
  return { distance: hit.distance, normal }
}

function entry(
  p: Vector3,
  q: Vector3,
  v: Vector3,
  range: number,
  edges: Vector3[],
  half: number[],
  eps: number,
) {
  const exact = () => exactEntry(p, q, v, range, edges, half)
  const offset = p.clone().sub(q)
  let first = 0,
    last = range,
    firstError = 0,
    lastError = 0,
    normal: Vector3 | null = null
  for (let i = 1; i < 6; i++) {
    for (let j = 0; j < i; j++) {
      const n = new Vector3().crossVectors(edges[i], edges[j])
      const length = n.length()
      if (!length && edges[i].equals(edges[j])) continue
      if (length < 1e-10) return exact()
      n.divideScalar(length)
      const span = half.reduce((r, h, k) => r + h * Math.abs(n.dot(edges[k])), 0)
      const speed = n.dot(v)
      const d = n.dot(offset)
      const error = eps / length
      if (!speed || !range) {
        const gap = Math.abs(d) - span
        if (gap > error) return null
        if (gap >= -error) return exact()
        continue
      }
      const lo = (speed > 0 ? -d - span : d - span) / Math.abs(speed)
      const hi = (speed > 0 ? -d + span : d + span) / Math.abs(speed)
      const dt = error / Math.abs(speed)
      if (!Number.isFinite(dt) || Math.abs(lo) <= dt || Math.abs(hi) <= dt) return exact()
      if (lo > first) {
        if (dt > eps * 1e5) return exact()
        first = lo
        firstError = dt
        normal = speed > 0 ? n.negate() : n
      } else if (lo + dt >= first - firstError) firstError = Math.max(firstError, dt)
      if (hi < last) {
        last = hi
        lastError = dt
      } else if (hi - dt <= last + lastError) lastError = Math.max(lastError, dt)
      if (Math.abs(first - last) <= firstError + lastError) return exact()
      if (first > last) return null
    }
  }
  return { distance: first, normal }
}

export function castOriented(
  p: Vector3,
  a: Box,
  v: Vector3,
  q: Vector3,
  b: Box,
  range: number,
  roundoff: number,
): CastContact | null {
  const edges = [...axesOf(a.rotation), ...axesOf(b.rotation)]
  const half = [...a.half, ...b.half]
  // Unit travel cannot hit beyond the sum of initial distance and bounding radii.
  // A large requested range must not inflate the tolerance on the contact patch.
  const eps = 2 * roundoff
  const hit = entry(p, q, v, range, edges, half, eps)
  if (!hit) return null
  const { distance, normal } = hit
  if (!normal) return { distance, initialContact: true, center: p.toArray(), normal: null, point: null }
  const at = p.clone().addScaledVector(v, distance)
  // The probe face most opposed to the normal contains its entire
  // supporting feature. Clip that face in target-relative coordinates.
  let face = 0
  for (let i = 1; i < 3; i++)
    if (Math.abs(edges[i].dot(normal)) > Math.abs(edges[face].dot(normal))) face = i
  const side = (i: number) => edges[i].clone().multiplyScalar(half[i])
  const center = at
    .clone()
    .sub(q)
    .addScaledVector(side(face), -Math.sign(edges[face].dot(normal)))
  let patch = corners(center, side((face + 1) % 3), side((face + 2) % 3))
  for (let i = 3; i < 6; i++) {
    patch = clip(patch, edges[i], half[i], eps)
    patch = clip(patch, edges[i].clone().negate(), half[i], eps)
  }
  if (!patch.length) throw Error('Could not resolve oriented box contact patch')
  const point = patch
    .reduce((sum, x) => sum.add(x), new Vector3())
    .divideScalar(patch.length)
    .add(q)
  return {
    distance,
    initialContact: false,
    center: at.toArray(),
    normal: normal.toArray(),
    point: point.toArray(),
  }
}
