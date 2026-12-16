import { Quaternion, Vector3 } from 'three'
import { fixedBatch } from './rigid-runtime.js'
import type { Collider } from './query.js'
import type { pivotTurn } from './rotation-sweep.js'

const zero = new Vector3()
const identity = new Quaternion()
let scratch: ReturnType<typeof fixedBatch> | undefined

// Linear motion of pivots, shortest-arc interpolation of both
// orientations. Work relative to the target to keep the gap well scaled.
export function segmentArc(
  {
    origin,
    motion,
    offset = zero,
    direction = zero,
    range = 0,
    turn,
    sourcePath,
    thickness = 0,
  }: {
    origin: Vector3
    motion: Vector3
    direction?: Vector3
    range?: number
    offset?: Vector3
    turn?: Quaternion
    sourcePath?: ReturnType<typeof pivotTurn>
    thickness?: number
  },
  target: Collider,
  next: Collider,
) {
  const batch = (scratch ??= fixedBatch('segment_arc_v1', 54))
  const p = batch.packet
  p[0] = target.ball ? 1 : target.box ? 0 : 2
  target.center.toArray(p, 1)
  target.rotation.toArray(p, 4)
  target.half.toArray(p, 8)
  next.center.toArray(p, 11)
  next.rotation.toArray(p, 14)
  ;(target.arm ?? zero).toArray(p, 18)
  origin.toArray(p, 21)
  motion.toArray(p, 24)
  offset.toArray(p, 27)
  direction.toArray(p, 30)
  p[33] = range
  p[34] = thickness
  ;(turn ?? identity).toArray(p, 35)
  ;(sourcePath?.arm ?? zero).toArray(p, 39)
  ;(sourcePath?.turn ?? identity).toArray(p, 42)
  const status = batch.run()
  if (status === 0) return null
  if (status === -2) throw Error('Rotating segment search did not converge. Increase physics substeps.')
  if (status !== 1) throw Error('Invalid rotating segment')
  const out = batch.packet
  return {
    time: out[46],
    distance: out[47],
    point: [out[48], out[49], out[50]] as [number, number, number],
    normal: [out[51], out[52], out[53]] as [number, number, number],
  }
}
