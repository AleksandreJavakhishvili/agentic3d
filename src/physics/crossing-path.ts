import { Vector3 } from 'three'
import { fixedBatch } from './rigid-runtime.js'

// Synchronous scratch. Copy each hit time or normal before the next query.
let scratch: ReturnType<typeof fixedBatch> | undefined
const zero = new Vector3()
function prepare(mode: number, p: Vector3, v = zero, a = zero) {
  const row = (scratch ??= fixedBatch('crossing_v1', 24)).packet
  row[0] = mode
  p.toArray(row, 1)
  v.toArray(row, 4)
  a.toArray(row, 7)
  return row
}
function hit() {
  const result = scratch!.run()
  if (result === -2) throw Error('Cylinder crossing did not converge. Reduce dt or increase substeps.')
  if (result < 0) throw Error('Invalid continuous collision query')
  if (result) return scratch!.packet[23]
}

type Cylinder = { axis: Vector3; radius: number; height: number }
export function prismEntry(
  p: Vector3,
  v: Vector3,
  a: Vector3,
  u: Vector3,
  first: Cylinder,
  second: Cylinder,
  entry: boolean,
) {
  const row = prepare(entry ? 7 : 6, p, v, a)
  u.toArray(row, 10)
  first.axis.toArray(row, 13)
  row[16] = first.radius
  row[17] = first.height
  second.axis.toArray(row, 18)
  row[21] = second.radius
  row[22] = second.height
  return hit()
}

function crossing(
  mode: number,
  p: Vector3,
  v: Vector3,
  a: Vector3,
  r: number,
  start: number,
  end: number,
  half?: Vector3,
) {
  const row = prepare(mode, p, v, a)
  row[10] = r
  row[11] = start
  row[12] = end
  half?.toArray(row, 13)
  return hit()
}

export function sphereEntry(p: Vector3, v: Vector3, a: Vector3, r: number, start = 0, end = 1) {
  return crossing(0, p, v, a, r, start, end)
}

export function boxEntry(p: Vector3, v: Vector3, a: Vector3, r: number, half: Vector3, entry = false) {
  return crossing(entry ? 3 : 2, p, v, a, r, 0, 1, half)
}

// Shape casts supply their own endpoint policy and distance limit.
export function boxPathEntry(p: Vector3, v: Vector3, a: Vector3, r: number, half: Vector3, limit = 1) {
  return crossing(1, p, v, a, r, 0, limit, half)
}

export function cylinderEntry(
  p: Vector3,
  v: Vector3,
  a: Vector3,
  radius: number,
  halfHeight: number,
  rounding = 0,
  xExtent = 0,
  yExtent = 0,
  entry = false,
) {
  const row = prepare(entry ? 9 : 8, p, v, a)
  row[10] = radius
  row[11] = halfHeight
  row[12] = rounding
  row[13] = xExtent
  row[14] = yExtent
  return hit()
}

function boxCylinderShape(row: Float64Array, half: Vector3, edges: Vector3[]) {
  row[10] = Math.max(half.x, half.y)
  row[11] = half.z
  for (let i = 0; i < 3; i++) edges[i].toArray(row, 12 + 3 * i)
}

export function obliqueCylinder(
  p: Vector3,
  v: Vector3,
  a: Vector3,
  half: Vector3,
  edges: Vector3[],
  entry: boolean,
) {
  boxCylinderShape(prepare(entry ? 11 : 10, p, v, a), half, edges)
  return hit()
}

// Gap mode returns the local normal in the unused velocity field.
export function obliqueGap(p: Vector3, half: Vector3, edges: Vector3[]) {
  boxCylinderShape(prepare(12, p), half, edges)
  const gap = hit()!
  return { gap, n: new Vector3().fromArray(scratch!.packet, 4) }
}

export function triangleGap(points: Vector3[], half: Vector3, cylinder: boolean, n: Vector3) {
  const row = prepare(cylinder ? 14 : 13, zero)
  half.toArray(row, 10)
  for (let i = 0; i < 3; i++) points[i].toArray(row, 13 + 3 * i)
  const gap = hit()!
  n.fromArray(scratch!.packet, 4)
  return gap
}

export function triangleSupport(n: Vector3, half: Vector3, cylinder: boolean) {
  const row = prepare(cylinder ? 16 : 15, n)
  half.toArray(row, 10)
  return hit()!
}
