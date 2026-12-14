import { Vector3 } from 'three'
import type { z } from 'zod'
import type { Solver } from '../physics.js'
import type { forceSchedule, forceDuration } from './push.js'

// Both solvers work in kg, mm and seconds. Hold the net world load constant
// through a fixed tick, independent of solver subdivisions.
type Load = { force: Vector3; moment: Vector3 }
export type Loads = Map<number, Load>

export function readLoad(load: Load) {
  return {
    newtons: load.force.clone().multiplyScalar(0.001).toArray(),
    torqueNmm: load.moment.clone().multiplyScalar(0.001).toArray(),
  }
}

export function forceSystem(schedule: z.output<typeof forceSchedule>, indices: Map<string, number>) {
  const pending = schedule
    .map((f) => ({ ...f, index: indices.get(f.target)! }))
    .sort((a, b) => a.start - b.start)
  const active = new Set<(typeof pending)[number]>()
  let next = 0
  function add({ ticks, ...force }: z.output<typeof forceDuration>, index: number, start: number) {
    if (active.size >= 4096) throw Error('Too many simultaneous forces')
    active.add({ ...force, index, start, end: start + ticks - 1 })
  }
  function step(tick: number, solver: Solver, disabled: Set<string>) {
    while (pending[next]?.start === tick) active.add(pending[next++])
    if (!active.size) return
    const result: Loads = new Map()
    for (const f of active) {
      if (f.end === tick) active.delete(f)
      if (disabled.has(f.target)) continue
      const net = result.get(f.index) ?? { force: new Vector3(), moment: new Vector3() }
      const force = new Vector3(...f.newtons).multiplyScalar(1000)
      if (f.at || f.space === 'local') {
        const { position, orientation } = solver.motion(f.index)
        if (f.space === 'local') force.applyQuaternion(orientation)
        if (f.at) {
          const offset =
            'local' in f.at
              ? new Vector3(...f.at.local).applyQuaternion(orientation)
              : new Vector3(...f.at.world).sub(position)
          net.moment.add(offset.cross(force))
        }
      }
      net.force.add(force)
      result.set(f.index, net)
    }
    return result
  }
  return { add, step }
}
