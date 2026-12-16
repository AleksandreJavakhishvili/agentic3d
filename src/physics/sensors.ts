import { segmentArc } from './segment-arc.js'
import { pivotTurn, rotatingOverlap } from './rotation-sweep.js'
import { Vector3 } from 'three'
import type { Scene } from '../types.js'
import type { PhysicsInput } from '../physics.js'
import { collider, sameOrientation } from './collider.js'
import { fitted } from './shape-casts.js'
import { sweepConvex } from './convex-cast.js'
import { canCollide, collisionLayers } from './layers.js'

type Pair = [string, string]
export type SensorEvent = { sensor: string; other: string; phase: 'begin' | 'end'; substep: number }
type Poses = Record<string, number[]>
const forward = new Vector3(1, 0, 0)

// Sensors keep their authored layer masks here. Their solver masks stay zero.
export function sensorSystem(
  instances: PhysicsInput['instances'],
  groups: number[],
  disabled: ReadonlySet<string>,
  members: ReadonlyMap<string, number[]>,
) {
  const sensors = instances.flatMap((b, i) => (b.config.sensor && b.owner === b.name ? [i] : []))
  if (!sensors.length) return
  const actors = instances.flatMap((b, i) => (b.config.sensor || b.owner !== b.name ? [] : [i]))
  const inside = new Map<number, Pair>()
  const events: SensorEvent[] = []
  const crossed = new Set<number>()
  function read(poses: Poses) {
    return instances.map((b) => {
      const c = collider(b, poses[b.name], poses[b.owner])
      return { ...c, shape: fitted(c) }
    })
  }
  let previous: ReturnType<typeof read>
  return {
    start(poses: Poses) {
      events.length = 0
      crossed.clear()
      previous = read(poses)
    },
    sample(poses: Poses, substep: number, final = true) {
      const current = read(poses)
      for (const i of sensors)
        for (const j of actors) {
          const sensor = instances[i].name,
            other = instances[j].name
          const key = i * instances.length + j
          const was = inside.has(key)
          let hit = false,
            transit = crossed.has(key)
          if (!disabled.has(sensor) && !disabled.has(other) && canCollide(groups[i], groups[j])) {
            parts: for (const si of members.get(sensor)!)
              for (const aj of members.get(other)!) {
                const a = current[si],
                  b = current[aj]
                hit = !!sweepConvex(b.shape, b.center, forward, a.shape, a.center, 0)
                if (hit) break parts
                if (!transit && !was) {
                  // Linear relative motion between samples. Never sweep a teleport made
                  // between ticks, or substitute a fixed orientation for a rotating solid.
                  const p = previous[si],
                    q = previous[aj]
                  const stable = (u: typeof a, v: typeof a) =>
                    (u.shape.ball && !v.arm) || sameOrientation(u.rotation, v.rotation)
                  if (stable(a, p) && stable(b, q)) {
                    const delta = b.center.clone().sub(q.center).sub(a.center).add(p.center)
                    const range = delta.length()
                    if (range > 0)
                      transit = !!sweepConvex(
                        q.shape,
                        q.center,
                        delta.normalize(),
                        p.shape,
                        p.center,
                        range,
                      )
                  } else {
                    if (substep === 1)
                      transit = !!sweepConvex(q.shape, q.center, forward, p.shape, p.center, 0)
                    if (!transit && (a.ball || b.ball)) {
                      // A sphere is a zero-length segment with finite thickness.
                      const [start, end, target, next] = a.ball ? [p, a, q, b] : [q, b, p, a]
                      transit = !!segmentArc(
                        {
                          origin: start.center,
                          motion: end.center.clone().sub(start.center),
                          thickness: start.ball,
                          sourcePath: pivotTurn(start, end),
                        },
                        target,
                        next,
                      )
                    } else if (!transit) transit = rotatingOverlap(p, q, a, b)
                  }
                }
              }
          }
          if (!final) {
            if (hit || transit) crossed.add(key)
            continue
          }
          if (!was && (hit || transit)) events.push({ sensor, other, phase: 'begin', substep })
          if (!hit && (was || transit)) events.push({ sensor, other, phase: 'end', substep })
          if (hit && !was) inside.set(key, [sensor, other])
          if (!hit && was) inside.delete(key)
        }
      if (final) crossed.clear()
      previous = current
    },
    state() {
      return {
        overlaps: Array.from(inside.values(), ([a, b]): Pair => [a, b]),
        events: events.map((e) => ({ ...e })),
      }
    },
  }
}

// Reserve one overlap and two transitions per substep for each eligible
// pair. A rule that changes a body's filter can admit new peers at runtime.
export function sensorBudget(physics: Scene['physics'], mutable = new Set<string>()) {
  const rigid = physics?.bodies ?? {}
  const bodies = Object.entries(rigid)
  if (!bodies.some(([, body]) => body.sensor)) return 0
  const groups = collisionLayers({ ...rigid, ...physics?.cloth })
  const masks = bodies.map(([name, body]) => ({
    sensor: body.sensor,
    group: groups(body, mutable.has(name) ? undefined : body.collidesWith),
  }))
  let pairs = 0
  for (const a of masks)
    if (a.sensor) for (const b of masks) if (!b.sensor && canCollide(a.group, b.group)) pairs++
  return pairs * (1 + 2 * (physics?.substeps ?? 1))
}
