import type { Vector3 } from 'three'
import { fixedBatch } from './rigid-runtime.js'

// Synchronous scratch. Only the hit time escapes a query.
let scratch: ReturnType<typeof fixedBatch> | undefined
function prepare(mode: number, p: Vector3 | undefined, v: Vector3, a: Vector3) {
  const row = (scratch ??= fixedBatch('crossing_v1', 24)).packet
  row[0] = mode
  if (p) p.toArray(row, 1)
  else row.fill(0, 1, 4)
  v.toArray(row, 4)
  a.toArray(row, 7)
  return row
}
function hit() {
  const result = scratch!.run()
  if (result < 0) throw Error('Invalid continuous collision query')
  if (result) return scratch!.packet[23]
}

export function triangleEntry(
  points: Vector3[],
  half: Vector3,
  cylinder: boolean,
  v: Vector3,
  a: Vector3,
) {
  const row = prepare(cylinder ? 5 : 4, undefined, v, a)
  half.toArray(row, 10)
  for (let i = 0; i < 3; i++) points[i].toArray(row, 13 + i * 3)
  return hit()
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
