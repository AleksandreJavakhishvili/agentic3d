import { orbit } from './rotation-sweep.js'
import { segmentArc } from './segment-arc.js'
import { Quaternion, Vector3 } from 'three'
import { collider, sameOrientation } from './collider.js'
import { sweepConvex, type Convex } from './convex-cast.js'
import { queryBatch, type QueryWorld } from './query.js'
import { expandRays, type RayBatch, type RayHit } from './rays.js'
import { fitted } from './shape-casts.js'

export type TransitOptions = { rays: RayBatch; index: number | 'any' }
export type RayTransit = {
  kind: 'rayTransit'
  index: number
  tick: number
  substep: number
  fraction: number
  hit: RayHit
}

// A finite beam is a degenerate box. Use an exactly aligned axis for
// cardinal beams so the aligned box and sphere solvers remain available.
function segment(direction: Vector3, halfLength: number): Convex {
  const axis =
    Math.abs(direction.x) >= Math.max(Math.abs(direction.y), Math.abs(direction.z))
      ? 0
      : Math.abs(direction.y) >= Math.abs(direction.z)
        ? 1
        : 2
  const basis = new Vector3().setComponent(axis, Math.sign(direction.getComponent(axis)))
  const rotation = new Quaternion().setFromUnitVectors(basis, direction)
  const half = new Vector3().setComponent(axis, halfLength)
  return {
    bound: halfLength,
    radius: 0,
    box: { half, rotation, inverse: rotation.clone().invert() },
    support: (n) => direction.clone().multiplyScalar(halfLength * Math.sign(n.dot(direction))),
  }
}

export function rayTransit({ rays, index }: TransitOptions) {
  const all = expandRays(rays)
  if (index !== 'any' && (!Number.isInteger(index) || !all[index]))
    throw Error('Missing rays entry at index ' + index)
  const batch = index === 'any' ? all : [all[index]]
  let previous: QueryWorld
  let result: RayTransit | null = null
  return {
    start(world: QueryWorld) {
      previous = world
      result = null
    },
    sample(poses: QueryWorld['poses'], tick: number, substep: number, count: number, lo = 0, hi = 1) {
      if (result) return
      const end = new Map(
        previous.instances.map((b) => [b.name, collider(b, poses[b.name], poses[b.owner])]),
      )
      const entries = queryBatch(
        batch,
        previous,
        (q, origin, direction, source) => {
          const half = q.maxDistance / 2
          const beam = segment(direction, half)
          const midpoint = origin.clone().addScaledVector(direction, half)
          const motion = new Vector3()
          let turn: Quaternion | undefined
          let sourcePath: ReturnType<typeof orbit>
          if (source) {
            const next = end.get(q.from!)!
            if (q.space === 'local' && !sameOrientation(next.rotation, source.rotation))
              turn = next.rotation.clone().multiply(source.inverse).normalize()
            sourcePath = orbit(source, next)
            motion.subVectors(next.center, source.center)
          }
          const offset = turn ? origin.clone().sub(source!.center) : new Vector3()
          return (target, _range, name) => {
            const next = end.get(name)!
            if (
              turn ||
              sourcePath ||
              ((!target.ball || target.arm) && !sameOrientation(next.rotation, target.rotation))
            )
              return segmentArc(
                { origin, direction, range: q.maxDistance, motion, turn, offset, sourcePath },
                target,
                next,
              )
            const travel = next.center.clone().sub(target.center)
            const relative = motion.clone().sub(travel)
            const length = relative.length()
            if (!length) return null
            // Hold the target fixed. The segment sweeps by the difference
            // of displacements. Translate the surface witness back at entry.
            const entry = sweepConvex(
              beam,
              midpoint,
              relative.divideScalar(length),
              fitted(target),
              target.center,
              length,
            )
            if (!entry || entry.initialContact) return null
            const time = entry.distance / length
            const point = new Vector3(...entry.point!).addScaledVector(travel, time)
            const distance = Math.max(
              0,
              Math.min(
                q.maxDistance,
                point.clone().sub(origin).addScaledVector(motion, -time).dot(direction),
              ),
            )
            return {
              time,
              distance,
              point: point.toArray(),
              normal: entry.normal!,
            }
          }
        },
        undefined,
        (_, entry) => entry?.time ?? 1,
      )
      for (const [i, entry] of entries.entries()) {
        if (!entry) continue
        const { time, ...hit } = entry
        const fraction = (substep - 1 + lo + (hi - lo) * time) / count
        if (!result || fraction < result.fraction)
          result = {
            kind: 'rayTransit',
            tick,
            substep,
            fraction,
            index: index === 'any' ? i : index,
            hit,
          }
      }
      previous = { ...previous, poses }
    },
    done: () => result !== null,
    hit: () => result && structuredClone(result),
  }
}
