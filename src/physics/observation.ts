import { localArm } from './collider.js'
import { Matrix4, Quaternion, Vector3 } from 'three'
import type { PhysicsInput } from '../physics.js'
import type { Scene } from '../types.js'

type Poses = Record<string, number[]>
type Instance = PhysicsInput['instances'][number]

// Reconstruct unforced intermediate samples from the same endpoints used by
// the ordinary sweep. Interpolate the mass center, not the mesh origin.
function between(b: Instance, from: number[], to: number[], u: number) {
  const p = new Vector3(),
    q = new Vector3(),
    r = new Quaternion(),
    s = new Quaternion()
  const matrix = new Matrix4(),
    scale = new Vector3()
  matrix.fromArray(from).decompose(p, r, scale)
  matrix.fromArray(to).decompose(q, s, scale)
  const pivot = b.drive ? new Vector3() : b.center.clone()
  if (b.assembly) pivot.sub(localArm(b.assembly))
  p.add(pivot.clone().applyQuaternion(r))
  q.add(pivot.clone().applyQuaternion(s))
  r.slerp(s, u).normalize()
  p.lerp(q, u).sub(pivot.applyQuaternion(r))
  return matrix.compose(p, r, scale).toArray()
}

export function animated(body: Instance, seconds: number) {
  const pose = body.drive!(seconds)
  return new Matrix4().compose(pose.position, pose.rotation, body.scale).toArray()
}

// Include loop seams and inherited transform keys. Build the schedule once
// per world and enumerate only keys inside the current solver interval.
export function animationIntervals(driven: Instance[], animation: NonNullable<Scene['animation']>) {
  const keys = [...new Set([0, ...driven.flatMap((b) => b.keyTimes?.() ?? [])])].sort((a, b) => a - b)
  const { duration, loop } = animation
  return (start: number, end: number, visit: (a: number, b: number) => void) => {
    let last = start
    const first = loop ? Math.floor(start / duration) : 0
    const final = loop ? Math.floor(end / duration) : 0
    if (!Number.isSafeInteger(final) || final - first > 1024)
      throw Error('Too many animation loops per physics substep')
    for (let cycle = first; cycle <= final; cycle++) {
      const base = cycle * duration
      // Tick arithmetic and cycle arithmetic can place the same boundary
      // a few ulps apart. Avoid a near-zero extra controller step.
      const epsilon = 8 * Number.EPSILON * Math.max(Math.abs(start), Math.abs(end))
      let low = 0,
        high = keys.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (base + keys[mid] <= last + epsilon) low = mid + 1
        else high = mid
      }
      for (let j = low; j < keys.length; j++) {
        const at = base + keys[j]
        if (at >= end - epsilon) break
        if (at > last + epsilon) {
          visit(last, at)
          last = at
        }
      }
    }
    visit(last, end)
  }
}

// Exclude the jump at a step key or discontinuous loop boundary when
// measuring continuous angular travel inside an animation interval.
export function beforeBoundary(a: number, b: number) {
  return Math.max(a, b - Math.max((b - a) * 1e-10, Number.EPSILON * Math.abs(b) * 4))
}

// Extra observation times never advance the solver or change the authored
// substep index. Split at key reversals before bounding cumulative turns.
export function observationTimes(instances: Instance[], animation: Scene['animation']) {
  const driven = instances.filter((b) => b.turn)
  if (!animation || !driven.length) return
  const intervals = animationIntervals(driven, animation)
  return (
    start: number,
    end: number,
    from: Poses,
    to: Poses,
    visit: (poses: Poses, lo: number, hi: number) => void,
    interior: boolean,
  ) => {
    // Some solvers interpolate only the shortest arc between kinematic
    // endpoints internally. Preserve the authored track for observations.
    if (interior) for (const body of driven) to[body.name] = animated(body, end)
    let budget = 1024,
      lo = 0
    function split(a: number, b: number, depth: number) {
      if (b <= a) return
      if (--budget < 0 || depth > 32)
        throw Error('Animation observation budget exceeded. Increase physics substeps.')
      const before = beforeBoundary(a, b)
      if (driven.some((body) => body.turn!(before) - body.turn!(a) > 90)) {
        const mid = (a + b) / 2
        split(a, mid, depth + 1)
        split(mid, b, depth + 1)
        return
      }
      const hi = (b - start) / (end - start)
      const poses =
        b === end
          ? to
          : Object.fromEntries(
              instances.map((body) => {
                const { name, drive, turn } = body
                if (drive && turn) return [name, animated(body, b)]
                return [
                  name,
                  body.config.type === 'fixed' ? from[name] : between(body, from[name], to[name], hi),
                ]
              }),
            )
      visit(poses, lo, hi)
      lo = hi
    }
    intervals(start, end, (a, b) => split(a, b, 0))
  }
}
