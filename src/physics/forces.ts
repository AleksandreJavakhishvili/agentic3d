import { Vector3 } from 'three'
import type { z } from 'zod'
import type { PhysicsInput, Solver } from '../physics.js'
import type { forceSchedule, forceDuration, mediumSchema } from './push.js'

// Both solvers work in kg, mm and seconds. Hold the net world load constant
// through a fixed tick, independent of solver subdivisions.
type Load = { force: Vector3; moment: Vector3 }
export type Loads = Map<number, Load>

export function addLoad(loads: Loads, index: number, force: Vector3, offset?: Vector3) {
  const net = loads.get(index) ?? { force: new Vector3(), moment: new Vector3() }
  net.force.add(force)
  if (offset) net.moment.add(new Vector3().crossVectors(offset, force))
  loads.set(index, net)
}

export function readLoad(load: Load, duration = 1) {
  return {
    newtons: load.force
      .clone()
      .multiplyScalar(0.001 / duration)
      .toArray(),
    torqueNmm: load.moment
      .clone()
      .multiplyScalar(0.001 / duration)
      .toArray(),
  }
}

export function forceSystem(
  schedule: z.output<typeof forceSchedule>,
  indices: Map<string, number>,
  {
    medium,
    instances,
    dt,
  }: Pick<PhysicsInput, 'instances' | 'dt'> & { medium?: z.output<typeof mediumSchema> },
) {
  const flow = new Vector3(...(medium?.flowMmS ?? [0, 0, 0]))
  const drag = Object.entries(medium?.dragAreaMm2 ?? {}).map(([target, area]) => {
    const index = indices.get(target)!
    const config = instances[index].config
    if (config.type !== 'dynamic') throw Error('Drag requires dynamic body ' + target)
    // kg/m³ to kg/mm³. Relative speeds stay in mm/s throughout.
    return { target, index, coefficient: 0.5e-9 * medium!.densityKgM3 * area, limit: config.mass / dt }
  })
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
    if (!active.size && !drag.length) return
    const result: Loads = new Map()
    for (const { target, index, coefficient, limit } of drag) {
      if (disabled.has(target)) continue
      const force = flow.clone().sub(solver.motion(index).velocity)
      // Bound the drag impulse by the relative momentum. A single coarse
      // step in a dense medium cannot reverse motion through drag alone.
      force.multiplyScalar(Math.min(limit, coefficient * force.length()))
      result.set(index, { force, moment: new Vector3() })
    }
    for (const f of active) {
      if (f.end === tick) active.delete(f)
      if (disabled.has(f.target)) continue
      let offset: Vector3 | undefined
      const force = new Vector3(...f.newtons).multiplyScalar(1000)
      if (f.at || f.space === 'local') {
        const { position, orientation } = solver.motion(f.index)
        if (f.space === 'local') force.applyQuaternion(orientation)
        if (f.at) {
          offset =
            'local' in f.at
              ? new Vector3(...f.at.local).applyQuaternion(orientation)
              : new Vector3(...f.at.world).sub(position)
        }
      }
      addLoad(result, f.index, force, offset)
    }
    return result
  }
  return { add, step, hasDrag: drag.length > 0 }
}
