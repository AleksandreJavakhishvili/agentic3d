import { fixedBatch } from './rigid-runtime.js'
import { Vector3, type Quaternion } from 'three'
import type { PhysicsInput } from '../physics.js'
export type Solid = {
  instance: { half: Vector3; config: Pick<PhysicsInput['instances'][number]['config'], 'shape'> }
  position: Vector3
  orientation: Quaternion
  inverse: Quaternion
  radius: number
}
type Contact = { n: Vector3; overlap: number }

export const strandTolerance = 1e-8

// One synchronous query at a time. Return detached normals so subsequent
// probes cannot overwrite a retained contact or a certificate witness.
let scratch: ReturnType<typeof fixedBatch> | undefined
function buffer() {
  return (scratch ??= fixedBatch('sphere_v1', 27))
}
export function packSolid(p: Float64Array, b: Solid) {
  p[0] = b.radius ? 1 : b.instance.config.shape === 'cylinder' ? 2 : 0
  b.position.toArray(p, 1)
  b.orientation.toArray(p, 4)
  if (b.radius) {
    p[8] = b.radius
    p[9] = p[10] = 0
  } else b.instance.half.toArray(p, 8)
}
function pack(p: Float64Array, b: Solid, start: Vector3, radius: number) {
  packSolid(p, b)
  start.toArray(p, 13)
  p[16] = radius
}
function solve(run: () => number) {
  const code = run()
  if (code < 0) throw Error('Invalid sphere contact query')
  return code > 0
}

// Cylinder sweep queries supply a local point and consume the normal in place.
export function cylinderDistance(n: Vector3, r: number, halfHeight: number) {
  const { packet: p, run } = buffer()
  p[0] = 3
  p[8] = r
  p[10] = halfHeight
  n.toArray(p, 13)
  solve(run)
  n.fromArray(p, 21)
  return -p[24]
}
export function sphereContact(
  position: Vector3,
  radius: number,
  b: Solid,
  margin = strandTolerance,
): Contact | undefined {
  const { packet: p, run } = buffer()
  pack(p, b, position, radius)
  p[11] = -1
  p[12] = margin
  if (!solve(run)) return
  return { n: new Vector3().fromArray(p, 21), overlap: p[24] }
}

export function taperedContact(
  start: Vector3,
  end: Vector3,
  radius: number,
  endRadius: number,
  solid: Solid,
  iterations = 36,
) {
  const { packet: p, run } = buffer()
  pack(p, solid, start, radius)
  p[11] = iterations
  p[12] = Infinity
  end.toArray(p, 17)
  p[20] = endRadius
  if (!solve(run)) throw Error('Missing tapered contact distance')
  return { n: new Vector3().fromArray(p, 21), overlap: p[24], t: p[25], slope: p[26] }
}
