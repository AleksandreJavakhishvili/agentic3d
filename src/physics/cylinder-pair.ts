import { prismEntry } from './crossing-path.js'
import { Vector3 } from 'three'
import { fixedBatch } from './rigid-runtime.js'
import type { Manifold, Shape } from './contact.js'

function cylinder(body: Shape, axis = new Vector3()) {
  const { x, y, z } = body.instance.half
  return {
    axis: axis.set(0, 0, 1).applyQuaternion(body.orientation),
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
  return prismEntry(delta, v, curve, u, a, b, entry)
}

// Rotation samples outlive the shared scratch buffer. Capture the cylinder
// axes and dimensions for later support queries at each sampled pose.
let scratch: ReturnType<typeof fixedBatch> | undefined
function prepare(mode: number) {
  const row = (scratch ??= fixedBatch('cylinders_v1', 30)).packet
  row[0] = mode
  return row
}
function execute() {
  const count = scratch!.run()
  if (count < 0) throw Error('Invalid cylinder pair query')
  return { count, row: scratch!.packet }
}
function write(row: Float64Array, at: number, shape: Cylinder) {
  shape.axis.toArray(row, at)
  row[at + 3] = shape.radius
  row[at + 4] = shape.height
}
function query(mode: number, a: Cylinder, b: Cylinder, d: Vector3) {
  const row = prepare(mode)
  d.toArray(row, 1)
  write(row, 4, a)
  write(row, 9, b)
  return execute()
}

const axisA = new Vector3(),
  axisB = new Vector3(),
  delta = new Vector3()
export function cylinderPair(first: Shape, second: Shape): Manifold | undefined {
  const { count, row } = query(
    0,
    cylinder(first, axisA),
    cylinder(second, axisB),
    delta.subVectors(first.position, second.position),
  )
  if (!count) return
  const points = []
  for (let i = 0; i < count; i++)
    points.push(new Vector3().fromArray(row, 18 + 3 * i).add(second.position))
  return { n: new Vector3().fromArray(row, 14), overlap: row[17], points }
}

export function cylinderGap(first: Shape, second: Shape) {
  const a = cylinder(first),
    b = cylinder(second)
  const { row } = query(1, a, b, first.position.clone().sub(second.position))
  return {
    n: new Vector3().fromArray(row, 14),
    gap: row[17],
    cross: new Vector3().fromArray(row, 18),
    support: (dir: Vector3) => query(2, a, b, dir).row[17],
  }
}

export function rimError(
  left: Vector3,
  right: Vector3,
  width: number,
  speed: number,
  curvature: number,
  radius: number,
) {
  const row = prepare(3)
  left.toArray(row, 1)
  right.toArray(row, 4)
  row[7] = width
  row[8] = speed
  row[9] = curvature
  row[10] = radius
  return execute().row[17]
}
