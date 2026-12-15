import { Vector3 } from 'three'
import { type Shape, type Manifold } from './contact.js'
import { fixedBatch } from './rigid-runtime.js'

// Synchronous scratch space. Copy every result before returning to the caller.
// The largest output is 15 separating axes with one projected extent each.
const output = 22
let scratch: ReturnType<typeof fixedBatch> | undefined
function write(p: Float64Array, at: number, box: Shape) {
  box.position.toArray(p, at)
  box.orientation.toArray(p, at + 3)
  box.instance.half.toArray(p, at + 7)
}
function query(a: Shape, b: Shape, mode: number, gap = 0, v?: Vector3, curve?: Vector3) {
  const { packet: p, run } = (scratch ??= fixedBatch('boxes_v1', output + 15 * 4))
  p[0] = mode
  p[1] = gap
  write(p, 2, a)
  write(p, 12, b)
  v?.toArray(p, output)
  curve?.toArray(p, output + 3)
  const count = run()
  if (count < 0) throw Error('Invalid box contact query')
  return { p: scratch.packet, count }
}
export function boxContact(
  a: Shape,
  b: Shape,
  includePoints = true,
  supportGap = 0,
): Manifold | undefined {
  return manifold(query(a, b, includePoints ? 1 : 0, supportGap))
}

export function boxCylinder(box: Shape, cylinder: Shape): Manifold | undefined {
  return manifold(query(box, cylinder, 5))
}

function manifold({ p, count }: ReturnType<typeof query>): Manifold | undefined {
  if (!count) return
  const points: Vector3[] = []
  for (let i = 1; i < count; i++) points.push(new Vector3().fromArray(p, output + 4 + (i - 1) * 3))
  return { n: new Vector3().fromArray(p, output), overlap: p[output + 3], points }
}

export function boxPairGap(a: Shape, b: Shape) {
  const { p } = query(a, b, 2)
  return { gap: p[output + 3], n: new Vector3().fromArray(p, output) }
}

// The time interval solver is shared with triangle and cylinder sweeps.
export function boxPairEntry(a: Shape, b: Shape, v: Vector3, curve: Vector3, entry = false) {
  const { p, count } = query(a, b, 4, Number(entry), v, curve)
  if (count) return p[output]
}
